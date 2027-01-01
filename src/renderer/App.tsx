import { quickSaveFailed, recordFolderVisit, startQuickDrag } from "./quick-access";
import { isGifDisplayName } from "./gif-player-controls";
import { useViewerTabImages } from "./viewer-tab-images";
import { readFocusedNavFolder } from "./folder-shortcut-dispatch";
import { useAssetCutState } from './use-asset-cut-state';
import {
  clipboardSelectionIds,
  hasNonEmptyDomTextSelection,
} from './clipboard-selection';
import { useMediaPlayback } from './use-media-playback';
import { LocalConfirmationHost, useLocalConfirmation, requestConfirmation } from "./local-confirmation";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";

import { Icon, type IconName } from "./Icons";
import { OnlineLinkDialog, type OnlineLinkDialogSubmitInput } from "./OnlineLinkDialog";
import {
  loadOnlineLinkPreferences,
  saveOnlineLinkPreferences,
} from "./online-link-preferences";
import { extractOnlineLinkFromClipboard, type OnlineAssetKind } from "../shared/online-assets";
import { isCurrentAiConnectionProbe } from "./ai-connection-probe-guard";
import { iconActionAttrs } from "./icon-action-attrs";
import { EditTextContextMenuHost } from "./edit-text-context-menu";
import { HoverTipHost } from "./hover-tip";
import {
  corruptAssetAffordance,
  isCorruptAsset,
  missingAssetAffordance,
  shouldShowMissingAssetOverlay,
} from "./availability-affordance";
import {
  readShowMissingLinkedFiles,
  writeShowMissingLinkedFiles,
} from "./linked-missing-preference";
import {
  assetTypeBadgeLabel,
  fileExtensionLabel,
  formatSequenceDuration,
  shouldShowAssetCardBadges,
  shouldShowDurationBadge,
  shouldShowExtensionBadge,
  shouldShowTypeBadgeAlongsideExtension,
} from "./asset-card-badges";
import {
  resolveAssetSourceBadgeLabel,
  shouldShowAssetSourceBadge,
} from "./asset-source-badge";
import {
  assetCardKey,
  isCardHoverPreviewable,
  isCardSequencePlayable,
  resolveAssetCardCoverUrl,
  sourceSrc,
} from "./asset-card-hover-preview";
import {
  DEFAULT_SPRITE_SHEET,
  detectSpriteSheetFromImageUrl,
  isSpriteEligibleAsset,
} from "./sprite-sheet-playback";
import { shouldShowThumbnailFailureBadge } from "./thumbnail-failure-badge";
import { viewportPriorityReportKey } from "../shared/viewport-priority";
import { createCoalescedFrame, VIEWPORT_REPORT_INTERVAL_MS } from "./coalesced-frame";
import { CANVAS_LAYOUT_COMMITTED_EVENT } from "./canvas-layout-commit-signal";
import {
  collectIntersectingCanvasAssetIds,
  composeBrowseViewportPriorityBands,
  orderedIdsForViewportPriorityReport,
} from "./viewport-priority-report";
import {
  assetSupportsThumbnail,
  isBenignThumbnailErrorCode,
} from "../shared/thumbnail-support";
import { AssetCardMedia } from "./AssetCardMedia";
import {
  findHoverPreviewViewForAsset,
  hasPreviewProviderForAsset,
  PluginCardHoverPreviewHost,
  usePluginHoverPreviews,
} from "./plugin-hover-previews";
import { FindSimilarBanner } from "./FindSimilarBanner";
import { useAssetCardHoverPreview } from "./use-asset-card-hover-preview";
import { SyncCardStatusBadge } from "./SyncCardStatusBadge";
import { formatSyncProgress } from "./sync-progress";
import { useSyncCardStatuses } from "./use-sync-card-status";
import { resolveSearchSnippetCaption } from "./search-snippet-caption";
import { parseSearchExpressionDetailed, searchExpressionReasonKey, splitSearchHighlights } from "./search-expression";
import type { parseSearchExpression } from "./search-expression";
import { ConvertLinkedDialog } from "./ConvertLinkedDialog";
import { LinkedRulesDialog } from "./LinkedRulesDialog";
import { TagManagementWorkspace } from "./TagManagementWorkspace";
import { BatchLinkedFolderRelinkDialog } from "./BatchLinkedFolderRelinkDialog";
import {
  extractOfflineLinkedRoots,
  type BatchLinkedFolderPreviewResult,
} from "../shared/linked-folder-batch-relink";
import { useFolderDeleteActions } from "./use-folder-delete-actions";
import { FolderMutationProjectionGate } from "./folder-mutation-projection";
import { useFolderMutationBridge } from "./use-folder-mutation-bridge";
import { canDeleteAssetFromDiskWithShortcut } from "./browse-key-command";
import { filteredFolderBrowseEntries } from "./filtered-folder-visibility";
import { useFilteredFolderCounts } from "./use-filtered-folder-counts";
import { useFolderOrganizeActions } from "./use-folder-organize-actions";
import { useFolderCommandShortcuts } from "./use-folder-command-shortcuts";
import { SearchHistoryPopover } from "./SearchHistoryPopover";
import {
  clearSearchHistory,
  filterSearchHistory,
  moveSearchHistoryIndex,
  readSearchHistory,
  readVisibleSearchHistoryCount,
  rememberSearchQuery,
  searchHistoryNavigationDirection,
} from "./search-history";
import { useWindowsBrowseShortcutBridge } from "./use-windows-browse-shortcut-bridge";
import { useCollectionCommandShortcuts } from "./use-collection-command-shortcuts";
import { useShortcutRuntimeVersion } from "./shortcut-provider";
import {
  listenForMouseShortcutInputs,
  listenForShortcutInputs,
  matchesRuntimeShortcut,
} from "./shortcut-runtime";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";
import { ExportDialog } from "./ExportDialog";
import { ImportDialog } from "./ImportDialog";
import { ImportLibraryChooserDialog, OpenLibraryChooserDialog } from "./ImportLibraryChooserDialog";
import type { FolderTreeExpandActions } from "./NavigationSidebar";
import { NavigationSidebarBoundary } from "./navigation-sidebar-boundary";
import {
  LibrarySwitcher,
  buildRecentLibraryMenuEntries,
  type LibrarySwitcherSyncState,
  type RecentLibraryMenuEntry,
} from "./LibrarySwitcher";
import { OfflineLinkedFolderBar } from "./OfflineLinkedFolderBar";
import {
  UnifiedJobsProgressBanner,
  type BackgroundJobBannerItem,
} from "./UnifiedJobsProgressBanner";
import {
  LibraryLoadingOverlay,
} from "./LibraryLoadingOverlay";
import { ImportProgressOverlay } from "./ImportProgressOverlay";
import { FileBatchProgressOverlay } from "./FileBatchProgressOverlay";
import { DeleteProgressOverlay } from "./DeleteProgressOverlay";
import { BlockingProgressOverlay } from "./BlockingProgressOverlay";
import {
  isBlockingImportOverlayVisible,
  shouldApplyImportProgressEvent,
} from "./import-progress-copy";
import { addRetiredImportId, runImportRpc } from "./import-progress-session";
import { isActiveDeleteProgress, isDeleteProgressCancelable } from "./delete-progress-copy";
import { activeLibrarySwitchActivity } from "./library-switch-safety";
import { createLibraryTransitionLock } from "./library-transition-lock";
import {
  advanceLibraryViewSession,
  invalidateLibraryViewSession,
  isCurrentLibraryViewSession,
  type LibraryViewSession,
  type LibraryViewSessionToken,
} from "./library-view-session";
import { createTrackedLibraryApi } from "./tracked-library-api";
import { useNativeDragReadyIds } from "./use-native-drag-readiness";
import { MainMenu } from "./MainMenu";
import {
  buildMainMenuSections,
  collectMainMenuCommandStates,
  SERPENT_VERSION,
  type MainMenuItem,
} from "./main-menu-items";
import { CanvasToolbarControls } from "./CanvasToolbarControls";
import { ScopeHistoryButtons } from "./ScopeHistoryButtons";
import { WorkspaceTabs } from "./WorkspaceTabs";
import {
  ScopeBreadcrumbs,
  buildScopeBreadcrumbSegments,
} from "./ScopeBreadcrumbs";
import {
  buildLinkedFolderBreadcrumbTrail,
  buildManagedFolderBreadcrumbTrail,
} from "./folder-breadcrumb-trail";
import { folderBrowseScope, folderSearchScope } from "./folder-browse-scope";
import { toggleFolderMultiSelection } from "./folder-selection-toggle";
import {
  linkedDirectoryName,
  linkedRevealFolderId,
  parseLinkedVirtualFolderId,
} from "../shared/linked-folder-tree";
import {
  resolveBrowseCanvasBodyLayout,
  resolveFolderBrowseParentId,
  resolveBrowseCreateFolderParentId,
  shouldShowFolderBrowseCards,
} from "./folder-browse-canvas";
import { formatBatchTagNotice } from "./batch-tag-notice";
import { useFolderInspector } from "./folder-inspector";
import { collectFolderCoverCandidateAssetIds } from "./folder-cover-refresh";
import { patchFolderNavigationCoverArtifact } from "./folder-cover";
import {
  FOLDER_COVER_PICKER_PAGE_SIZE,
  folderCoverPickerAssetMatches,
  folderCoverPickerImageFilter,
  folderCoverPickerSearchQuery,
} from "./folder-cover-picker";
import {
  decrementScopeCount,
  removeAssetIdsLocally,
} from "./asset-local-refresh";
import { FolderCard } from "./FolderCard";
import {
  isFolderRecursiveEnabled,
  loadFolderRecursivePreferences,
  saveFolderRecursivePreferences,
  withFolderRecursiveEnabled,
} from "./folder-recursive-preferences";
import {
  FOLDER_BROWSE_CARD_PREFERENCES_CHANGED,
  loadFolderBrowseCardPreferences,
} from "./folder-browse-card-preferences";
import {
  hasFeatureHintBeenShown,
  isFeatureHintEnabled,
  loadFeatureHintPreferences,
  saveFeatureHintPreferences,
  withFeatureHintShown,
} from "./feature-hint-preferences";
import {
  recursiveSubfoldersHintKey,
  shouldFlashRecursiveSubfoldersHint,
} from "./recursive-subfolders-hint";
import {
  LINKED_FOLDER_ADD_HINT_KEY,
  shouldShowLinkedFolderAddHint,
} from "./linked-folder-add-hint";
import { resolveSearchFolderResults } from "./search-folder-results";
import { useT, useLocale, translateForLocale, type AppLocale } from "./i18n";
import type { AiApiFormat, AiLanguageId } from "../shared/ai-endpoints";
import { DEFAULT_AI_API_FORMAT, DEFAULT_AI_MODELS } from "../shared/ai-endpoints";
import type { LibraryAiEffectiveConfig } from "../shared/library-api";
import type { SerpentMcpSettingsApi } from "../shared/mcp";
import type { SerpentNetworkApi } from "../shared/network-settings";
import type { HistoryStatus } from "../shared/protocol/responses";
import { isEditableTextTarget } from "../shared/edit-context-menu";
import type { SearchQuery, SpriteSheetMetadata } from "../shared/asset-types";
import {
  browseStateForWorkspaceNavigation,
  historyReplayClosesPreview,
  workspaceNavigationKeepsLiveDiscovery,
} from "./workspace-discovery-navigation";
import {
  browseEntryUnderPreview,
  type WorkspaceNavLocation,
  type WorkspaceNavViewport,
  DEFAULT_TAG_MANAGEMENT_VIEW_STATE,
  type TagManagementViewState,
  workspaceNavLocationsEqual,
} from "./workspace-nav-history";
import {
  scheduleScopedSearch,
  type WorkspaceNavigationHistoryMode,
  type WorkspaceNavigationToken,
} from "./workspace-navigation-coordinator";
import type {
  WorkspaceRenderSnapshot,
  WorkspaceVirtualLayoutSnapshot,
} from "./workspace-render-snapshot-cache";
import {
  assetFolderWorkspaceLocation,
  createDefaultWorkspaceTabBrowseState,
  createWorkspaceTabs,
  resolveWorkspaceTagExpression,
  workspaceLocationHostsAssetList,
  workspaceTabBrowseStateHasDiscoveryInput,
  type WorkspaceTabBrowseState,
  type WorkspaceTabSession,
} from "./workspace-tabs";
import {
  buildWorkspaceTabsSession,
  readWorkspaceTabsSession,
  resolveCurrentWindowSessionId,
  writeWorkspaceTabsSession,
} from "./workspace-tabs-session";
import { useWorkspaceTabsController } from "./use-workspace-tabs";
import { presentWorkspaceTab } from "./workspace-tab-presentation";
import {
  captureWorkspaceNavViewport,
  pendingWorkspaceViewportAction,
  resolveWorkspaceScrollTop,
  restoreWorkspaceNavViewport,
  shouldRestoreViewportAfterBrowseReload,
} from "./workspace-scroll-position";
import { mergeAssetSummaries } from "./merge-asset-summaries";
import {
  RelinkPreview,
  type BatchRelinkPreviewSession,
  formatRelinkExamplePath,
} from "./RelinkPreview";
import { MoveDialog } from "./MoveDialog";
import { RestoreDialog } from "./RestoreDialog";
import { ImageSequenceDialog } from "./ImageSequenceDialog";
import { ImageSequenceImportDialog } from "./ImageSequenceImportDialog";
import { ImportSpaceDialog } from "./ImportSpaceDialog";
import { DEFAULT_IMAGE_SEQUENCE_FPS } from "../shared/image-sequence";
import { applyImportPrepareResult } from "./apply-import-prepare-result";
import { ImportSourceFailureDialog } from "./ImportSourceFailureDialog";
import {
  canBeginImportDecisionSubmit,
  shouldSuppressImportContinueError,
} from "./import-conflict-submit";
import { NameConflictDialog } from "./NameConflictDialog";
import { ContentDuplicateDialog } from "./ContentDuplicateDialog";
import {
  loadImportConflictPreferences,
  rememberDuplicateDecision,
  rememberNameConflictDecision,
  type RememberedDuplicateDecision,
  type RememberedNameConflictDecision,
} from "./import-conflict-preferences";
import {
  nextImportConflictPhaseAfterName,
  resolveImportConflictPresentation,
  type ImportConflictPhase,
} from "./import-conflict-flow";
import { RenameDialog } from "./RenameDialog";
import {
  CreateDialog,
  type CreateLibraryPhase,
} from "./CreateDialog";
import { CollectionEditorDialog } from "./CollectionEditorDialog";
import { FolderCoverPickerDialog } from "./FolderCoverPickerDialog";
import { LibraryResourcePickerDialog } from "./LibraryResourcePickerDialog";
import {
  AiConfigDialog,
  type AiConnectionState,
} from "./AiConfigDialog";
import {
  buildAiConfigSetInput,
  saveAiConfigAndPreferences,
  type AiConfigPersistDraft,
  type AiConfigPersistOverrides,
} from "./ai-config-persistence";
import {
  cancellationAffectsAiBatch,
  collectRecentAiFailureCodes,
  computeAiBatchProgressForJobs,
  progressFromAiProgressEvent,
  type AiBatchProgressSnapshot,
  type AiProgressJobUpdate,
} from "./ai-analyze-progress";
import { summarizeAiFailureCodes } from "./ai-job-error-message";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  normalizeAiAnalysisSettings,
  toWireAiAnalysisSettings,
  type AiAnalysisSettingsWire,
} from "../shared/ai-analysis-settings";
import { AppSettingsDialog } from "./AppSettingsDialog";
import { LibrarySettingsDialog } from "./LibrarySettingsDialog";
import { OpenSyncLibraryDialog } from "./OpenSyncLibraryDialog";
import { AppLogDialog } from "./AppLogDialog";
import { LibraryRecoveryDialog } from "./LibraryRecoveryDialog";
import { ScriptSandboxPreviewDialog } from "./ScriptSandboxPreviewDialog";
import { FindDuplicatesDialog } from "./FindDuplicatesDialog";
import {
  shouldApplyLibraryLifecycleEvent,
  shouldDetachLibraryOnOpening,
} from "./library-lifecycle-sync";
import { createLibraryClosedHandler } from "./library-closed-view-ownership";
import { shouldRefreshContentForLibraryChange } from "./library-change-refresh";
import { AboutDialog } from "./AboutDialog";
import { ReleaseNotesDialog } from "./ReleaseNotesDialog";
import { consumeStartupReleaseNotesTrigger } from "./release-notes-preferences";
import { OpenSourceLicensesDialog } from "./OpenSourceLicensesDialog";
import { playTaskCompletionSound } from "./task-completion-sound";
import type {
  AppUpdateCheckResult,
  AppUpdateInstallResult,
  AppUpdateProgress,
  SerpentAppUpdateApi,
} from "../shared/app-update";
import { AppSettingsEntry } from "./AppSettingsEntry";
import type { AppSettingsCategoryId } from "./app-settings-sections";
import {
  loadAiAnalysisEnabled,
  loadAiUiPreferences,
  saveAiAnalysisEnabled,
  saveAiUiPreferences,
  type AiUiPreferences,
} from "./ai-ui-preferences";
import {
  imageSequenceImportFlags,
  loadImageSequencePreferences,
  saveImageSequencePreferences,
} from "./image-sequence-preferences";
import {
  loadViewerChromePreferences,
  saveViewerChromePreferences,
} from "./viewer-chrome-preferences";
import {
  isPostImportSequenceOfferId,
  postImportFrameGroupsForAction,
  postImportSequencePlanFromAssets,
  type PostImportSequencePlan,
} from "./post-import-image-sequences";
import type { ImageSequenceConfirmPurpose } from "./image-sequence-import-dialog";
import { resolveAssetSummariesForSelection } from "./image-sequence-selection";
import {
  SmartCollectionSettingsDialog,
  type SmartCollectionSettingsTarget,
} from "./SmartCollectionSettingsDialog";
import { MediaJobsDialog } from "./MediaJobsDialog";
import {
  formatPluginJobPluginName,
  formatPluginJobProgressMessage,
  getPluginJobDisplayProgress,
} from "./plugin-job-display";
import { AiConnectionFailureDialog } from "./AiConnectionFailureDialog";
import { FatalAlertDialog } from "./FatalAlertDialog";
import { useShellLayout } from "./ui/use-shell-layout";
import { CriticalConfirmationDialog } from "./CriticalConfirmationDialog";
import { useCriticalConfirmationPrompt } from "./use-critical-confirmation-prompt";
import { McpScriptApprovalDialog } from "./McpScriptApprovalDialog";
import { useMcpScriptApproval } from "./use-mcp-script-approval";
import { useAiConnectionFailure } from "./use-ai-connection-failure";
import {
  hasActivePluginJobs,
  selectPluginJobActivity,
} from "./plugin-job-activity";
import { JobStatusCoordinator } from "./job-status-coordinator";
import {
  appendMediaJobListPage,
  applyMediaJobSummary,
  replaceMediaJobListPage,
  type MediaJobSummarySnapshot,
} from "./media-job-status-state";
import { MEDIA_JOB_LIST_PAGE_SIZE } from "../shared/media-jobs";
import { useScrollbarActivity } from "./use-scrollbar-activity";
import { splitFilenameForDisplay } from "./filename-display";

import {
  ContextMenuProvider,
  useContextMenu,
} from "./context-menu";
import { resolveBrowseContextMenuIntent } from "./browse-selection-menu";
import { buildMultiAssetMenuSkipReport, browseScopeFromVirtualLayout } from "./menu-skip-report";
import { useAssetSelection } from "./useAssetSelection";
import { buildMarqueeLayoutKey } from "./marquee-layout-key";
import {
  readPublishedCanvasAssetLayout,
  readPublishedCanvasAssetLayoutIndex,
} from "./canvas-asset-layout";
import { useSelectionKeyboard } from "./use-selection-keyboard";
import { useBrowseCommandKeyboard } from "./use-browse-command-keyboard";
import { useWorkspaceTabShortcuts } from "./use-workspace-tab-shortcuts";
import { resolveBrowsePasteDestination } from "./browse-paste-target";
import { useWorkspaceMouseNavigation } from "./use-workspace-mouse-navigation";
import {
  shouldOpenTrashRestoreDialog,
  silentTrashRestoreRequest,
  type TrashRestoreRequest,
} from "./trash-restore-flow";
import { isBrowseScopeAffectedByFolderTrash } from "./folder-trash-scope";
import {
  useBrowserSessionPersist,
  useBrowserSessionRestore,
  usePendingRestoredAssetFocus,
} from "./use-browser-session-restore";
import { useExtensionActiveContext } from "./use-extension-active-context";
import { useExtensionSaveReveal } from "./use-extension-save-reveal";
import { usePendingAssetReveal } from "./use-pending-asset-reveal";
import { missingNavigationSummaryIsFailure } from "./blocking-navigation-summary";
import {
  browseScopeForAsset,
  currentScopeShowsRevealAssets,
  pendingRevealFromAssets,
  sharedBrowseScopeForAssets,
  type PendingAssetReveal,
} from "./pending-asset-reveal";
import { resolveInspectorTagTarget } from "./inspector-tag-target";
import { useBatchActions } from "./useBatchActions";
import { useShellFileActions } from "./use-shell-file-actions";
import { useInspectorMultiEdit } from "./use-inspector-multi-edit";
import { useInspectorAssetMetadata } from "./use-inspector-asset-metadata";
import { useInspectorFieldHandlers } from "./use-inspector-field-handlers";
import { canProjectLocalMoveOut, projectMoveCounts } from "./asset-move-projection";
import {
  applyWindowResizeToSidePanels,
  AUTO_COLLAPSE_LEFT_WIDTH_PX,
  AUTO_COLLAPSE_RIGHT_WIDTH_PX,
  AUTO_RESTORE_LEFT_WIDTH_PX,
  AUTO_RESTORE_RIGHT_WIDTH_PX,
  type ResponsiveSidePanelsState,
} from "./responsive-side-panels";
import { useAssetDragDropHandlers } from "./use-asset-drag-drop-handlers";
import { useDialogEscapeDismiss } from "./use-dialog-escape-dismiss";
import { useEscapeLayer } from "./escape-layer-stack";
import { isImeKeyboardEvent } from "./ime-safe-dismiss";
import { PluginToolbarButtons } from "./plugin-toolbar-contributions";
import { usePluginShortcutKeyboard } from "./plugin-shortcut-contributions";
import { usePluginInputCaptureFanIn } from "./use-plugin-input-capture-fanin";
import { usePluginInputCaptureModalSeam } from "./use-plugin-input-capture-modal-seam";
import {
  isPluginSidebarViewsEnabled,
  PluginSidebarViewPanel,
  usePluginSidebarViews,
} from "./plugin-sidebar-views";
import {
  findFormatViewerForAsset,
  PluginFormatViewer,
  usePluginFormatViewers,
} from "./plugin-format-viewers";
import { usePluginFormatFilters } from "./plugin-format-filters";
import { useKeepAliveEntries } from "./plugin-view-keepalive";
import { ShellSurface, ViewerSurface } from "./ui/surfaces";
import { resolvePluginViewTitle } from "./plugin-iframe-view-host";
import { PluginCrashAttributionHost } from "./PluginCrashAttributionHost";
import { PluginUiDialogHost } from "./plugin-ui-dialog-host";
import { PluginWorkspaceViews } from "./plugin-workspace-views";
import { useExternalImportHandlers } from "./use-external-import-handlers";
import {
  CrossWindowAssetDragOverlay,
  UnsavedWindowCloseDialog,
} from "./CrossWindowAssetDragOverlay";
import { resolveFolderDisplayName } from "./cross-window-asset-dnd";
import type { ProcessAssetDragBroadcast } from "../shared/multi-window";
import type { externalImportPayload } from "./external-import-transfer";
import { useMultiWindowWorkspace } from "./use-multi-window-workspace";
import { useFolderDragDropHandlers } from "./use-folder-drag-drop-handlers";
import { WorkspaceNoticeBanner } from "./WorkspaceNoticeBanner";
import { WorkspaceToolsOverflow } from "./WorkspaceToolsOverflow";
import {
  MANAGED_FOLDERS_DRAG_TYPE,
  resolveDraggedFolderIds,
} from "./folder-drag-drop";
import { managedFolderSubtree } from "./managed-folder-subtree";
import { importSummaryMessage, shouldNotifyImportCompletion } from "./import-summary";
import { automationCommandToast } from "./automation-command-toast";
import {
  resolveDialogEscapeAction,
  type DialogEscapeSnapshot,
} from "./dialog-escape-stack";
import { beginInlineRenameTextSelection } from "./inline-rename-text-selection";
import { splitAssetFileName, useAssetRename } from "./useAssetRename";
import { useInlineFolderEdit } from "./use-inline-folder-edit";
import { useInlineSmartCollectionEdit } from "./use-inline-smart-collection-edit";
import { usePanelResize } from "./use-panel-resize";
import { useToastNotifications } from "./useToastNotifications";
import { Notice } from "./ui/patterns";
import { DialogShell } from "./ui/patterns";
import {
  clearDirtyPluginView,
  findDirtyPluginView,
  getDirtyPluginViews,
  useDirtyPluginViews,
  type DirtyPluginViewEntry,
} from "./plugin-unsaved-guard";
import {
  AI_CONNECTION_HEARTBEAT_MS,
  aiAnalyzeConnectionReady,
  aiAnalyzeShowsDisconnectGlyph,
  shouldRunAiConnectionHeartbeat,
} from "./ai-connection-heartbeat";
import {
  MANAGED_ASSETS_DRAG_TYPE,
  parseManagedAssetDrag,
  resolveDragDropMode,
  resolveDraggedAssetIds,
} from "./asset-drag-drop";
import {
  ASSET_DRAG_PREVIEW_HEIGHT,
  ASSET_DRAG_PREVIEW_WIDTH,
  dismissAssetDragPreview,
  setAssetDragPreviewCopyMode,
  showAssetDragPreview,
} from "./asset-drag-preview";
import { DimensionFilterBar } from "./DimensionFilterBar";
import { buildTagFilterClauses, resolveTagFilterSets } from "./dimension-filter-selection";
import {
  buildActiveFilterChips,
  clearTagDiscoveryFilter,
  type ClearableFilterId,
} from "./active-discovery-filters";
import { resolveBrowseEmptyState, resolveImportMenuCopy } from "./browse-empty-state";
import { BrowseEmptyActions } from "./BrowseEmptyActions";
import type { AssetDateFilterValue } from "./asset-date-filter";
import { CanvasPrefixReadout } from "./CanvasPrefixReadout";
import {
  advanceCanvasTypeaheadInput,
  EMPTY_CANVAS_TYPEAHEAD,
  focusCanvasTypeaheadAsset,
  type CanvasTypeaheadState,
} from "./canvas-prefix-typeahead";
import { freezeSelectedAssets } from "./freeze-selected-assets";
import {
  canRedoBrowseSelection,
  canUndoBrowseSelection,
  EMPTY_BROWSE_SELECTION_HISTORY,
  recordBrowseSelectionChange,
  redoBrowseSelection,
  undoBrowseSelection,
  type BrowseSelectionHistoryState,
} from "./browse-selection-history";
import { trashedFromLabel } from "./trashed-from-label";
import {
  buildTrashBreadcrumbHops,
  filterTrashedAssetsAtTombstone,
  filterTrashedFoldersAtTombstone,
} from "./trash-browse";
import { invertSelection } from "./invert-selection";
import { trashedFoldersToBrowseEntries } from "./trashed-folder-entries";
import { computeMasonrySelectionAssetIds } from "./masonry-selection-order";
import { resolveMasonryTabTarget } from "./masonry-focus-order";
import { shuffleBrowseItems, shuffledIndexOrder } from "./client-shuffle";
import {
  toMessage,
  messageForPublicError,
  LibraryOperationError,
  libraryOpenBlockingTitleKey,
} from "./error-utils";
import {
  isUserCancellation,
  userCancellationNoticeKey,
} from "./user-cancellation";
import {
  importedSequenceFrameUrl,
  type SequencePreviewFrame,
  type SequencePreviewSource,
} from "./image-sequence-preview";

import type { EntityAppearance, EntityAppearanceTarget } from "../shared/entity-appearance";
import type {
  AiSearchPlan,
  AssetSummary,
  BrowseLayoutEntry,
  AssetMetadataResult,
  CollectionSummary,
  FilterClause,
  FolderBrowseEntry,
  LinkedFolderRule,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SearchScope,
  SmartCollectionSummary,
  SortDefinition,
  TagSummary,
  TrashedFolderSummary,
} from "../shared/asset-types";
import { smartCollectionQueryDefinitionSchema } from "../shared/asset-types";
import {
  assetsRemainingAfterMembership,
  type BrowseMembershipChange,
} from "./browse-filter-membership";
import type { FolderNavigationCover, LibraryNavigationSummary } from "../shared/library-navigation";
import { LIBRARY_ROOT_FOLDER_ID, isLibraryRootFolderId } from "../shared/library-root-folder";
import { DEFAULT_COLOR_SIMILARITY } from "../shared/color-filter-presets";
import { loadColorFilterPreferences } from "./color-filter-preferences";
import {
  loadSemanticSearchPreferences,
  saveSemanticSearchPreferences,
  subscribeSemanticSearchPreferences,
  type SemanticSearchPageSize,
} from "./semantic-search-preferences";
import { semanticSearchNotice } from "./semantic-index-copy";
import { appendSemanticCleanupNotice } from "./semantic-cleanup-notice";
import {
  mergeKeywordAndSemanticRanks,
  orderRelevanceIdsBySortedIds,
  semanticBrowseRegistration,
} from "./semantic-browse";
import { isEmbeddingServiceSelectionId } from "../shared/embedding/http-service";
import {
  embeddingInputModalitiesForAdapter,
  embeddingServiceTextOnly,
  LOCAL_SEMANTIC_ENCODE_MODALITIES,
} from "../shared/embedding/modalities";
import {
  semanticBackgroundWorkActive,
  semanticToolbarReady,
} from "./semantic-work";
import { resolveEffectiveEmbeddingSelection } from "../shared/embedding/library-binding";
import { subscribeEmbeddingCatalog, subscribeEmbeddingInstallActivity } from "./embedding-catalog-events";
import {
  resolveFindSimilar,
  resolveSimilarSourceCoverUrl,
  canFindSimilarForAsset,
  type FindSimilarSource,
} from "./find-similar";
import { isSemanticSearchModelId, type EmbeddingIndexSnapshot, type SemanticSearchModelId } from "../shared/embedding/profile";
import { hasMeaningfulSmartCollectionCondition } from "../shared/smart-collection-query";
import { compactFormatFilterTokens } from "../shared/text-media";
import type {
  SerpentLibraryApi,
  EmbeddingHttpServiceSummary,
  LibraryApiResult,
  ImportValidatedResult,
  MediaJobStatus,
  AiJobStatus,
  PluginJobStatus,
} from "../shared/library-api";
import type { SerpentShellApi } from "../shared/external-url";
import type { SerpentAutomationScriptApi } from '../shared/automation-script-api';
import type { SerpentPluginManagerApi } from '../shared/plugin-manager-api';
import type { PluginContributionContext } from "../plugins/plugin-context";
import type { AppLogEntry, ReadAppLogResult } from "../shared/app-log";
import type {
  ImportConflictPlan,
  ImportSourceFailurePlan,
  ImportSpaceShortagePlan,
  ImageSequenceImportOffer,
  RendererLibrarySummary,
  ExportProgressEvent,
  ImportProgressEvent,
  SyncProgressEvent,
  DeleteProgressEvent,
  FileBatchProgressEvent,
} from "../shared/protocol/responses";
import {
  AssetPreviewModal,
  type AssetPreviewModalHandle,
  type ViewerExternalStatusBanner,
} from "./AssetPreviewModal";
import {
  buildActiveDesktopFiltersAndSort,
  buildDesktopUserState,
  type DesktopWorkspaceTabInput,
} from "./desktop-user-state";
import {
  applyFilterClausesToCallbacks,
  findFirstVisibleAssetForScroll,
  useDesktopWorkspaceControl,
} from "./use-desktop-workspace-control";
import { TextAssetPreviewTile } from "./TextAssetPreviewTile";
import { WindowEdgeResizeHandles } from "./WindowEdgeResizeHandles";
import { WindowsWindowControls } from "./WindowsWindowControls";
import { useViewerChromeIdle } from "./use-viewer-chrome-idle";
import { useViewerVolume } from "./use-viewer-volume";
import { hasActiveModalDialog, useDialogFocusTrap } from "./use-dialog-focus-trap";
import { AssetContextMenu } from "./AssetContextMenu";
import {
  buildPluginBrowseScope,
  buildPluginViewerState,
} from "./plugin-context-state";
import { createPluginMenuContributionContext } from "./plugin-contribution-context";
import { InspectorPanel } from "./InspectorPanel";
import { dispatchFocusedTagClipboardCommand } from "./inspector-tag-shortcuts";
import {
  assetCaptionAlignClass,
  nextCanvasCaptionAlign,
  CARD_SIZE_MAX,
  CARD_SIZE_MIN,
  loadCanvasPreferences,
  saveCanvasPreferences,
  shouldShowGridDimensions,
  type CanvasPreferences,
} from "./canvas-preferences";
import {
  loadAudioPreviewPreferences,
  saveAudioPreviewPreferences,
} from "./audio-preview-preferences";
import {
  loadImageRotationPreferences,
  saveImageRotationPreferences,
} from "./image-rotation-preferences";
import {
  loadBrowseSortPreferences,
  loadSearchSortPreferences,
  saveBrowseSortPreferences,
  saveSearchSortPreferences,
  type SearchSortField,
} from "./browse-sort-preferences";
import {
  FOLDER_CARD_ROW_INLINE_PADDING_PX,
  browseCardLayoutWidthPx,
  elementContentBoxWidthPx,
  masonryAlignedFolderWidthPx,
} from "./folder-card-width";
import { BrowseLayoutPreview } from "./BrowseLayoutPreview";
import { assetSummaryFromLayoutEntry, browseRankFromPublishedId } from "./browse-window-slots";
import { isGeometryPlaceholder } from "./browse/use-virtual-browse-session";
import { deferNavigationHydration } from "./browse/defer-navigation-hydration";
import {
  permuteVirtualBrowseLayout,
  virtualLayoutEntryForAsset,
  virtualLayoutPublishedId,
  type VirtualBrowseLayout,
} from "./browse/virtual-browse-layout";
import { formatBytes, formatShortDate } from "./format-file-meta";
import {
  libraryTransferKindFromOperation,
  type LibraryTransferKind,
} from "./library-transfer-progress";
import {
  BROWSE_PAGE_SIZE,
  fetchFirstRankedBrowsePage,
  registerBrowseSearchPage,
  registerBrowseSmartCollectionPage,
  useBrowsePagination,
} from "./use-browse-pagination";
import {
  enumerateDiscreteCardSizes,
  nearestDiscreteCardSize,
  masonryStops, masonryStopForSize,
  nextDiscreteCardSizeFromWheelDelta,
  stepDiscreteCardSize,
} from "./card-size-stops";
import { assetGridLayoutStyle } from "./asset-grid-layout";
import { JustifiedAssetRows } from "./justified-asset-rows";
import { MasonryColumns } from "./masonry-columns";
import {
  applyAssetThumbnailPatches,
  AssetDimensionPublicationTracker,
  type AssetThumbnailPatch,
} from "./asset-thumbnail-patches";
import {
  AssetThumbnailPatchQueue,
  DeferredVersionedThumbnailPatches,
  resolveQueuedAssetThumbnailPatches,
} from "./asset-thumbnail-patch-queue";
import {
  expandThumbnailCardEvents,
  shouldProjectThumbnailCompletion,
} from "./thumbnail-completion-projection";
import {
  captureAnchor,
  pickNearestCard,
  rectLikeFromDomRect,
  type AnchorCard,
  type CanvasAnchor,
} from "./canvas-scroll-anchor";
import {
  cancelScheduledAnchorRestore,
  captureReflowAnchorFromCards,
  retainReflowAnchor,
  scheduleAnchorRestore,
  type ScrollOffsetSnapshot,
} from "./canvas-reflow-restore";
import { interruptPreviewReturnForReflow } from "./preview-return-interruption";
import {
  captureBrowseViewSnapshot,
  type BrowseViewSnapshot,
} from "./view-restore";
import { inTagBranch, movedTagPath, type TagBranchMove } from "../shared/tag-branches";
import type { TagDragActions } from "./use-tag-drag";
import { tagRenameError } from "./tag-rename-error";
import { tagBranchKey, tagBrowseDefinition, resolveTagScope, tagScopeFilter } from "./tag-browse-definition";
import { scheduleBrowseViewRestore } from "./browse-view-restore-scheduler";
import {
  canvasHasPreviewScrollHold,
  installBrowseScrollWriteSpy,
  logBrowseScrollWrite,
  PREVIEW_SCROLL_HOLD_MS,
  setCanvasPreviewScrollHold,
  shouldApplyRestoredFocusScroll,
} from "./browse-scroll-debug";
import {
  isMacPlatform,
  type CommandPlatform,
} from "./commands/command-types";
import { usesWindowsStyleShell } from "./renderer-platform";
import {
  defaultKeyboardCardSize,
  dispatchGlobalZoomMenuAction,
  dispatchGlobalZoomMenuCommandIfAllowed,
  GLOBAL_ZOOM_MENU_ACTION_EVENT,
  matchGlobalZoomShortcut,
  type GlobalZoomAction,
  shouldIgnoreGlobalZoomShortcut,
} from "./global-zoom-shortcuts";

const IS_MAC_PLATFORM = isMacPlatform(navigator.userAgent);
// Windows-style shell: Windows and Linux (see usesWindowsStyleShell).
const IS_WINDOWS_PLATFORM = usesWindowsStyleShell(navigator.userAgent);

const SHORTCUT_PLATFORM: CommandPlatform = IS_MAC_PLATFORM ? "mac" : "windows";
/**
 * Minimum spacing between full browse reloads triggered by a remote library's
 * change sequence.
 *
 * Serpent-yti0 established that `revision_artifacts` / `jobs` writes bump the
 * shared change sequence, and that a full `searchAssets` per bump freezes the
 * canvas. Non-network libraries were fixed by ignoring those bumps; network
 * libraries still re-read, because another computer's asset changes genuinely
 * only arrive that way. This interval is that cross-instance visibility delay.
 */
const NETWORK_LIBRARY_RELOAD_INTERVAL_MS = 750;

type RendererWindow = Window & {
  serpent?: {
    library?: SerpentLibraryApi;
    shell?: SerpentShellApi;
    appUpdate?: SerpentAppUpdateApi;
    automation?: SerpentAutomationScriptApi;
    plugins?: SerpentPluginManagerApi;
    mcp?: SerpentMcpSettingsApi;
    network?: SerpentNetworkApi;
    e2e?: {
      useNativeAssetDrag?: boolean;
      getRequestCount: (type: string) => number;
    };
  };
};
type UiState =
  | "booting"
  | "idle"
  | "creating"
  | "opening"
  | "closing"
  | "loading"
  | "importing"
  | "ready";
type LibraryLoadingState = {
  name: string | null;
  operation?: "opening" | "deleting";
};

const LIBRARY_LOADING_DISPLAY_DELAY_MS = 3_000;

function useDelayedVisibility(active: boolean, delayMs: number): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!active) {
      // Clear the previous activation so a later slow open gets its own
      // three-second grace period instead of reusing stale visibility.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset is the falling-edge cleanup for this timer state
      setVisible(false);
      return;
    }

    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs]);

  return visible;
}

type QueryNumericRangeState = {
  min: string;
  max: string;
  exclude: boolean;
};
type QueryFilterSnapshot = {
  formatFilter: string;
  excludeFormatFilter: boolean;
  tagFilter: string;
  tagFilterExpression?: string;
  tagFilterMode?: "selection" | "expression";
  tagFilterLastValidExpression?: string;
  excludeTagFilter: boolean;
  excludedTagFilter: string;
  includeAiTagFilter: boolean;
  tagFilterMatch: "any" | "all";
  ratingFilter: string;
  excludeRatingFilter: boolean;
  includeAiRatingFilter: boolean;
  favoriteFilter: "any" | "yes" | "no";
  sourceUrlFilter: "any" | "yes" | "no";
  availabilityFilter: "any" | "available" | "missing";
  excludeAvailabilityFilter: boolean;
  widthRange: QueryNumericRangeState;
  heightRange: QueryNumericRangeState;
  aspectRatioRange: QueryNumericRangeState;
  aspectRatioRanges: Array<{ min: string; max: string }>;
  longEdgeRange: QueryNumericRangeState;
  durationRange: QueryNumericRangeState;
  dateFilter?: AssetDateFilterValue | null;
};
// REQ-FOLDER-007 removed the "folder" kind: folder create/rename now happens
// inline in the directory tree (use-inline-folder-edit), not in a dialog.
type DialogKind = "library" | "tag" | "collection" | null;
type AssetScope = "all" | "root" | string;
type WorkspaceNavigationRequest = Readonly<{
  token?: WorkspaceNavigationToken;
  historyMode: WorkspaceNavigationHistoryMode;
  isCurrent: () => boolean;
  deferReveal?: boolean;
  browseState?: WorkspaceTabBrowseState;
  browseStateTabId?: string;
}>;
type OrganizationKind = "collection" | "smart";
type OrganizationRenameTarget = {
  kind: OrganizationKind;
  id: string;
  name: string;
};
function renderFilenameHighlights(value: string, searchValue: string, keyPrefix: string): ReactNode {
  const segments = splitSearchHighlights(value, searchValue, "filename");
  // Keep the ordinary, non-search path as a text node. Wrapping every
  // segment in an inline span prevents text-overflow from producing the
  // intended middle ellipsis inside the flex prefix.
  if (segments.length === 1 && !segments[0]!.matched) {
    return segments[0]!.text;
  }
  return segments.map((segment, index) =>
    segment.matched ? (
      <mark className="search-text-highlight" key={`${keyPrefix}-match-${index}`}>
        {segment.text}
      </mark>
    ) : (
      <span key={`${keyPrefix}-text-${index}`}>{segment.text}</span>
    ),
  );
}

function renderMiddleEllipsisFilename(name: string, searchValue: string): ReactNode {
  const parts = splitFilenameForDisplay(name);
  return (
    <>
      <span className="asset-filename-prefix">
        {renderFilenameHighlights(parts.prefix, searchValue, "filename-prefix")}
      </span>
      {parts.tail ? (
        <span className="asset-filename-tail">
          {renderFilenameHighlights(parts.tail, searchValue, "filename-tail")}
        </span>
      ) : null}
      {parts.extension ? (
        <span className="asset-filename-extension">
          {renderFilenameHighlights(parts.extension, searchValue, "filename-extension")}
        </span>
      ) : null}
    </>
  );
}

type SearchDefinition = {
  search?: SearchQuery;
  filters?: FilterClause[];
  sort?: SortDefinition;
};

type ActiveSemanticResultSnapshot = {
  libraryId: string;
  relevanceAssetIds: readonly string[];
  pageSize: SemanticSearchPageSize;
  similaritySource?: FindSimilarSource;
};

function ToolButton({
  label,
  icon,
  onClick,
  pressed,
  disabled,
  className,
}: {
  label: string;
  icon: IconName;
  onClick?: () => void;
  pressed?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      aria-pressed={pressed}
      className={className ?? "tool-button"}
      disabled={disabled}
      onClick={onClick}
      type="button"
      {...iconActionAttrs(label)}
    >
      <Icon name={icon} />
    </button>
  );
}

function AppInner() {
  const shellLayout = useShellLayout();
  const localConfirmation = useLocalConfirmation();
  const shortcutRuntimeVersion = useShortcutRuntimeVersion();
  const t = useT();
  const { locale } = useLocale();
  const rawLibraryApi = (window as RendererWindow).serpent?.library;
  const nativeAssetDragEnabled = !(window as RendererWindow).serpent?.e2e
    || Boolean((window as RendererWindow).serpent?.e2e?.useNativeAssetDrag);
  const shellApi = (window as RendererWindow).serpent?.shell;

  useEffect(() => {
    document.body.classList.toggle("platform-darwin", IS_MAC_PLATFORM);
  }, []);

  useScrollbarActivity();

  // Library / folder / assets (existing)
  const [library, setLibrary] = useState<RendererLibrarySummary | null>(null);
  const nativeDragReadyIds = useNativeDragReadyIds(rawLibraryApi, library?.libraryId);
  const libraryRef = useRef<RendererLibrarySummary | null>(null);
  libraryRef.current = library;
  const [recentLibraries, setRecentLibraries] = useState<
    RecentLibraryMenuEntry[]
  >([]);
  const [folders, setFolders] = useState<ManagedFolderSummary[]>([]);
  const [linkedFolders, setLinkedFolders] = useState<LinkedFolderSummary[]>([]);
  const [batchLinkedRelinkOpen, setBatchLinkedRelinkOpen] = useState(false);
  const [batchLinkedRelinkPreview, setBatchLinkedRelinkPreview] =
    useState<BatchLinkedFolderPreviewResult | null>(null);
  const [batchLinkedRelinkBusy, setBatchLinkedRelinkBusy] = useState(false);
  const promptedBatchRelinkLibraryIdsRef = useRef<Set<string>>(new Set());
  const tagManagementViewStateRef = useRef<TagManagementViewState>(
    DEFAULT_TAG_MANAGEMENT_VIEW_STATE,
  );
  const [tagManagementInitialState, setTagManagementInitialState] =
    useState<TagManagementViewState>(DEFAULT_TAG_MANAGEMENT_VIEW_STATE);
  const [tagManagementSessionKey, setTagManagementSessionKey] = useState(0);
  const [linkedRulesEditor, setLinkedRulesEditor] = useState<{
    folderId: string;
    name: string;
    rules: LinkedFolderRule[];
  } | null>(null);
  const [convertLinkedDialog, setConvertLinkedDialog] = useState<{
    folderId: string;
    name: string;
    targetFolderId: string;
  }>({ folderId: "", name: "", targetFolderId: "" });
  const [managedFolderToLinkedMove, setManagedFolderToLinkedMove] = useState<{
    folderId: string;
    folderName: string;
    assetCount: number;
    linkedFolderId: string;
    relativePath: string;
    targetName: string;
    submitting: boolean;
  } | null>(null);
  const [assets, setAssets] = useState<AssetSummary[]>([]);
  const [findSimilarSource, setFindSimilarSource] = useState<FindSimilarSource | null>(null);
  const findSimilarTokenRef = useRef(0);
  const activeSemanticResultRef = useRef<ActiveSemanticResultSnapshot | null>(null);
  const semanticSortGenerationRef = useRef(0);
  const assetsRef = useRef<AssetSummary[]>([]);
  const syncBrowseFilterMembershipRef = useRef<
    (change: BrowseMembershipChange) => void
  >(() => undefined);
  useEffect(() => {
    assetsRef.current = assets;
  }, [assets]);
  const [browseLayout, setBrowseLayout] = useState<BrowseLayoutEntry[]>([]);
  const [virtualBrowseLayout, setVirtualBrowseLayout] =
    useState<VirtualBrowseLayout | null>(null);
  const [layoutThumbnailArtifacts, setLayoutThumbnailArtifacts] = useState<{
    libraryId: string;
    ids: Map<string, string>;
  }>({ libraryId: "", ids: new Map() });
  const [assetScope, setAssetScope] = useState<AssetScope>("all");
  const assetScopeRef = useRef<AssetScope>(assetScope);
  assetScopeRef.current = assetScope;
  // REQ-FOLDER-001/002/003/010: direct child folder cards shown above assets
  // when the current browse parent is a managed folder or the managed root.
  const [folderBrowseEntries, setFolderBrowseEntries] = useState<FolderBrowseEntry[]>([]);
  const [folderNavigationCovers, setFolderNavigationCovers] = useState<readonly FolderNavigationCover[]>(
    [],
  );
  const [folderCustomCoverIds, setFolderCustomCoverIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const folderNavigationCoversRef = useRef<readonly FolderNavigationCover[]>([]);
  const [folderCoverPicker, setFolderCoverPicker] = useState<{
    folderIds: string[];
    assetId: string;
  } | null>(null);
  const [customCoverPickerAssetId, setCustomCoverPickerAssetId] = useState<string | null>(null);
  // Serpent-d0nv: bump to re-fetch folder browse entries when a cover
  // candidate's thumbnail becomes ready (progressive cover refresh).
  const [folderBrowseRefreshToken, setFolderBrowseRefreshToken] = useState(0);
  const folderCoverCandidateAssetIdsRef = useRef<ReadonlySet<string>>(new Set());
  /** Full trash tombstone list for hierarchy browse (Serpent-6pcd). */
  const [trashedFolders, setTrashedFolders] = useState<TrashedFolderSummary[]>(
    [],
  );
  const [trashBrowseTombstoneId, setTrashBrowseTombstoneId] = useState<
    string | null
  >(null);
  const [masonryGridWidth, setMasonryGridWidth] = useState(0);
  const assetGridRef = useRef<HTMLDivElement | null>(null);
  const [fatalDialogTitle, setFatalDialogTitle] = useState<string | null>(null);
  const [fatalAlertAlreadyOpen, setFatalAlertAlreadyOpen] = useState(false);
  const pendingAlreadyOpenPathRef = useRef<string | null>(null);
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const managedImportTargetFolderIdRef = useRef<string | undefined>(undefined);
  const [allAssetCount, setAllAssetCount] = useState(0);
  const [rootAssetCount, setRootAssetCount] = useState(0);
  const [selectedAssetId, setSelectedAssetId] = useState<string | undefined>();
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const selectedNativeDragReady = useMemo(
    () => selectedAssetIds.every((id) => nativeDragReadyIds.has(id)),
    [nativeDragReadyIds, selectedAssetIds],
  );
  // Session persistence must wait until the startup restore has applied the
  // saved scope and selection; otherwise the initial empty React state can
  // overwrite the last browsed asset in localStorage.
  const [browserSessionReady, setBrowserSessionReady] = useState(false);
  const [uiState, setUiState] = useState<UiState>("booting");
  const [libraryLoading, setLibraryLoading] =
    useState<LibraryLoadingState | null>(null);
  const uiStateRef = useRef(uiState);
  uiStateRef.current = uiState;
  const busy = [
    "booting",
    "creating",
    "opening",
    "closing",
    "loading",
    "importing",
  ].includes(uiState);
  const libraryTransitionLockRef = useRef<ReturnType<typeof createLibraryTransitionLock> | null>(null);
  const libraryTransitionLock =
    libraryTransitionLockRef.current ??
    (libraryTransitionLockRef.current = createLibraryTransitionLock());
  const libraryTransitionInlineOpeningRef = useRef<
    "open-eagle" | "open-billfish" | null
  >(null);
  const libraryLocationOperationRef = useRef(false);
  const libraryWriteDepthRef = useRef(0);
  const libraryWriteInFlightRef = useRef(false);
  const [, forceLibraryWriteState] = useState(false);
  const beginLibraryWrite = useCallback(() => {
    libraryWriteDepthRef.current += 1;
    libraryWriteInFlightRef.current = true;
    forceLibraryWriteState(true);
  }, []);
  const endLibraryWrite = useCallback(() => {
    libraryWriteDepthRef.current = Math.max(0, libraryWriteDepthRef.current - 1);
    const active = libraryWriteDepthRef.current > 0;
    libraryWriteInFlightRef.current = active;
    forceLibraryWriteState(active);
  }, []);
  const api = useMemo(
    () =>
      rawLibraryApi
        ? createTrackedLibraryApi(
            rawLibraryApi,
            beginLibraryWrite,
            endLibraryWrite,
            libraryTransitionLock.runWrite,
          )
        : undefined,
    [beginLibraryWrite, endLibraryWrite, libraryTransitionLock, rawLibraryApi],
  );
  const [audioPreviewPrefersCover, setAudioPreviewPrefersCover] = useState(
    () => loadAudioPreviewPreferences().preferCover,
  );
  const applyAudioPreviewPreference = useCallback((preferCover: boolean) => {
    saveAudioPreviewPreferences({ version: 1, preferCover });
    setAudioPreviewPrefersCover(preferCover);
  }, []);
  const [bakeImageRotation, setBakeImageRotation] = useState(
    () => loadImageRotationPreferences().bakeIntoFile,
  );
  const applyBakeImageRotation = useCallback((bakeIntoFile: boolean) => {
    saveImageRotationPreferences({ version: 1, bakeIntoFile });
    setBakeImageRotation(bakeIntoFile);
  }, []);
  const libraryIdForAudioPreview = library?.libraryId;
  useEffect(() => {
    if (!api || !libraryIdForAudioPreview) return;
    void api.setAudioPreviewPreference({
      libraryId: libraryIdForAudioPreview,
      preferCover: audioPreviewPrefersCover,
    });
  }, [api, audioPreviewPrefersCover, libraryIdForAudioPreview]);
  // Keep AI readiness (hasKey) and active-library AI binding in sync without opening settings.
  useEffect(() => {
    if (!api) return;
    void loadAiConfig(library?.libraryId ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on api identity or library switch
  }, [api, library?.libraryId]);
  // Toast + fatal alert (REQ-SHELL-010 / Serpent-99lv): controller owns
  // auto-dismiss, stack ordering, and the toast closing lifecycle.
  const {
    renderedStack: renderedToastStack,
    fatal: fatalAlertMessage,
    setError,
    setWarning,
    setNotice,
    setFatal,
    dismissToast,
    dismissImportUndoToken,
    handleToastTransitionEnd,
  } = useToastNotifications();
  const workerRecoveryStateRef = useRef<'ready' | 'recovering' | 'failed'>('ready');
  const [workerRecoveryState, setWorkerRecoveryState] = useState<'ready' | 'recovering' | 'failed'>('ready');
  const dismissFatalAlert = useCallback(() => {
    setFatalAlertAlreadyOpen(false);
    setFatalDialogTitle(null);
    setFatal(null);
  }, [setFatal]);
  const dismissAlreadyOpenPrompt = useCallback(() => {
    pendingAlreadyOpenPathRef.current = null;
    dismissFatalAlert();
  }, [dismissFatalAlert]);

  const showBlockingError = useCallback(
    (title: string, message: string, options?: { alreadyOpen?: boolean }) => {
      if (options?.alreadyOpen !== true) {
        pendingAlreadyOpenPathRef.current = null;
      }
      setFatalAlertAlreadyOpen(options?.alreadyOpen === true);
      setFatalDialogTitle(title);
      setFatal(message);
    },
    [setFatal],
  );

  // NAS/SMB 库提示不再用常驻 banner（破坏界面一体性），改为每次打开库时
  // 弹一次普通 warning toast。networkStorage 由打开动作决定，同一库不变，
  // 按库身份（libraryId）去重即可，不必依赖整个 library 对象。
  useEffect(() => {
    if (library?.networkStorage) {
      setWarning(t("shell.networkStorageNotice"));
    }
  }, [library?.networkStorage, library?.libraryId, setWarning, t]);

  // 恢复提示（备份/抢救后）不再用常驻 banner，改为打开库时弹一次确认弹窗；
  // 同一库只弹一次（ref 记录），避免 recovery 对象引用抖动导致重复弹窗。
  const recoveryNotifiedLibraryIdRef = useRef<string | null>(null);
  useEffect(() => {
    const recovery = library?.recovery;
    if (
      recovery &&
      library?.libraryId !== recoveryNotifiedLibraryIdRef.current
    ) {
      recoveryNotifiedLibraryIdRef.current = library.libraryId;
      setLibraryRecoveryDialogOpen(true);
    }
  }, [library?.recovery, library?.libraryId]);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [createLibraryPhase, setCreateLibraryPhase] =
    useState<CreateLibraryPhase>("start");
  const hadLibraryRef = useRef(false);
  const [dialogValue, setDialogValue] = useState(() => t("shell.myLibrary"));
  const [conflicts, setConflicts] = useState<ImportConflictPlan | null>(null);
  const [importSourceFailurePlan, setImportSourceFailurePlan] =
    useState<ImportSourceFailurePlan | null>(null);
  const [importSpacePlan, setImportSpacePlan] = useState<ImportSpaceShortagePlan | null>(null);
  const [importSpaceSubmitting, setImportSpaceSubmitting] = useState(false);
  const importSpaceTargetFolderIdRef = useRef<string | null | undefined>(undefined);
  const pendingImportTargetFolderIdRef = useRef<string | null | undefined>(undefined);
  const undoingImportTokensRef = useRef<Set<string>>(new Set());
  const [importDecisionSubmitting, setImportDecisionSubmitting] =
    useState(false);
  const importDecisionSubmittingRef = useRef(false);
  const completedImportIdRef = useRef<string | null>(null);
  const retiredImportIdsRef = useRef<Set<string>>(new Set());
  const [imageSequenceImportOffer, setImageSequenceImportOffer] =
    useState<ImageSequenceImportOffer | null>(null);
  const [imageSequenceImportIndex, setImageSequenceImportIndex] = useState(0);
  const imageSequenceOfferIdRef = useRef<string | null>(null);
  const [imageSequenceImportError, setImageSequenceImportError] = useState<
    string | null
  >(null);
  const [imageSequenceImportSubmitting, setImageSequenceImportSubmitting] =
    useState(false);
  const postImportSequencePlanRef = useRef<PostImportSequencePlan | null>(null);
  const [imageSequenceConfirmPurpose, setImageSequenceConfirmPurpose] =
    useState<ImageSequenceConfirmPurpose>("import");

  useEffect(() => {
    const offerId = imageSequenceImportOffer?.offerId ?? null;
    if (offerId !== imageSequenceOfferIdRef.current) {
      imageSequenceOfferIdRef.current = offerId;
      setImageSequenceImportIndex(0);
    }
  }, [imageSequenceImportOffer]);

  /**
   * Serpent-866c20：确认面板的预览来源。导入后成组时帧已经是库内资产（走 source
   * 通道）；导入前的候选帧只交给 Main 的 offerId + 帧号解析，Renderer 不经手路径。
   */
  const imageSequencePreviewSource = useMemo((): SequencePreviewSource | null => {
    const offer = imageSequenceImportOffer;
    if (!offer) return null;
    const index = Math.min(
      imageSequenceImportIndex,
      Math.max(0, offer.sequences.length - 1),
    );
    const sequence = offer.sequences[index];
    if (!sequence) return null;
    const planned = postImportSequencePlanRef.current?.sequences[index];
    if (planned && planned.frameAssetIds.length > 0) {
      const frames: SequencePreviewFrame[] = [];
      planned.frameAssetIds.forEach((assetId, offset) => {
        const revisionId = planned.frameRevisionIds[offset];
        // 没有修订就无法按 source 协议取源文件，宁可少一帧也不给坏 URL。
        if (!revisionId) return;
        frames.push({
          frameNumber:
            planned.frameNumbers[offset] ?? sequence.firstFrame + offset,
          url: importedSequenceFrameUrl(offer.libraryId, assetId, revisionId),
        });
      });
      return frames.length > 0 ? { kind: "assets", frames } : null;
    }
    if (!offer.offerId || isPostImportSequenceOfferId(offer.offerId)) return null;
    return {
      kind: "pending",
      offerId: offer.offerId,
      sequenceIndex: index,
      firstFrame: sequence.firstFrame,
      frameCount: sequence.frameCount,
    };
  }, [imageSequenceImportIndex, imageSequenceImportOffer]);
  const [conflictPhase, setConflictPhase] = useState<ImportConflictPhase | null>(
    null,
  );
  const [duplicateDecision, setDuplicateDecision] =
    useState<RememberedDuplicateDecision>("skip");
  const [nameDecision, setNameDecision] =
    useState<RememberedNameConflictDecision>("keep-both");
  const [rememberNameConflict, setRememberNameConflict] = useState(false);
  const [rememberDuplicate, setRememberDuplicate] = useState(false);
  const resolveImportConflictsRef = useRef<
    (
      plan: ImportConflictPlan,
      name: RememberedNameConflictDecision,
      duplicate: RememberedDuplicateDecision,
    ) => Promise<void>
  >(async () => {});
  const presentImportConflicts = useCallback((
    plan: ImportConflictPlan,
    targetFolderId?: string | null,
  ) => {
    pendingImportTargetFolderIdRef.current = targetFolderId;
    const prefs = loadImportConflictPreferences();
    const presentation = resolveImportConflictPresentation(plan, prefs);
    setImportSourceFailurePlan(null);
    setConflicts(plan);
    setNameDecision(presentation.nameDecision);
    setDuplicateDecision(presentation.duplicateDecision);
    setRememberNameConflict(false);
    setRememberDuplicate(false);
    setConflictPhase(presentation.phase);
    if (presentation.phase === null) {
      void resolveImportConflictsRef.current(
        plan,
        presentation.nameDecision,
        presentation.duplicateDecision,
      );
    }
  }, []);
  const clearImportConflictsUi = useCallback(() => {
    setConflicts(null);
    setConflictPhase(null);
  }, []);
  const presentImportSourceFailure = useCallback((
    plan: ImportSourceFailurePlan,
    targetFolderId?: string | null,
  ) => {
    pendingImportTargetFolderIdRef.current = targetFolderId;
    clearImportConflictsUi();
    setImportSourceFailurePlan(plan);
  }, [clearImportConflictsUi]);
  const clearImportSourceFailureUi = useCallback(() => {
    setImportSourceFailurePlan(null);
  }, []);
  const presentImportSpacePlan = useCallback((
    plan: ImportSpaceShortagePlan,
    targetFolderId?: string | null,
  ) => {
    pendingImportTargetFolderIdRef.current = targetFolderId;
    importSpaceTargetFolderIdRef.current = targetFolderId;
    setImportSpacePlan(plan);
  }, []);
  const clearImportSpaceUi = useCallback(() => {
    setImportSpacePlan(null);
    importSpaceTargetFolderIdRef.current = undefined;
  }, []);
  const getImportTargetName = useCallback((targetFolderId: string | null | undefined) => (
    targetFolderId
      ? folders.find((folder) => folder.folderId === targetFolderId)?.name ?? t("menu.libraryRoot")
      : t("menu.libraryRoot")
  ), [folders, t]);
  const [sidePanelsState, setSidePanelsState] = useState<ResponsiveSidePanelsState>(() => ({
    leftOpen: window.innerWidth >= AUTO_RESTORE_LEFT_WIDTH_PX,
    rightOpen: window.innerWidth >= AUTO_RESTORE_RIGHT_WIDTH_PX,
    autoCollapsedLeft: window.innerWidth <= AUTO_COLLAPSE_LEFT_WIDTH_PX,
    autoCollapsedRight: window.innerWidth <= AUTO_COLLAPSE_RIGHT_WIDTH_PX,
  }));
  const leftOpen = sidePanelsState.leftOpen;
  const rightOpen = sidePanelsState.rightOpen;
  const setLeftOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setSidePanelsState((prev) => {
        const resolved = typeof next === "function" ? next(prev.leftOpen) : next;
        if (resolved === prev.leftOpen && !prev.autoCollapsedLeft) return prev;
        return { ...prev, leftOpen: resolved, autoCollapsedLeft: false };
      });
    },
    [],
  );
  const setRightOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setSidePanelsState((prev) => {
        const resolved = typeof next === "function" ? next(prev.rightOpen) : next;
        if (resolved === prev.rightOpen && !prev.autoCollapsedRight) return prev;
        return { ...prev, rightOpen: resolved, autoCollapsedRight: false };
      });
    },
    [],
  );
  useEffect(() => {
    const onWindowResize = () => {
      setSidePanelsState((prev) => applyWindowResizeToSidePanels(prev, window.innerWidth));
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);
  const sidePanelsOpenRef = useRef({ leftOpen, rightOpen });
  sidePanelsOpenRef.current = { leftOpen, rightOpen };
  const skipGlobalLayoutPersistenceRef = useRef(
    resolveCurrentWindowSessionId() !== "primary",
  );
  const [viewerTextDirtyEntry, setViewerTextDirtyEntry] = useState<{
    readonly assetId: string;
    readonly dirty: boolean;
  } | null>(null);
  const [viewerExternalBannerEntry, setViewerExternalBannerEntry] = useState<{
    readonly assetId: string;
    readonly banner: ViewerExternalStatusBanner;
  } | null>(null);
  const showTrashLiveRef = useRef(false);
  const foldersLiveRef = useRef(folders);
  foldersLiveRef.current = folders;
  const linkedFoldersLiveRef = useRef(linkedFolders);
  linkedFoldersLiveRef.current = linkedFolders;
  const advanceOpenViewerRef = useRef<(removedId: string) => void>(
    () => undefined,
  );
  const panelResizeReleaseRef = useRef<() => void>(() => undefined);
  // REQ-SHELL-007 / REQ-SHELL-011: draggable nav/inspector pane widths + auto-hide.
  const {
    navPanelWidth,
    inspectorPanelWidth,
    resizing: panelResizing,
    shellStyle: panelResizeShellStyle,
    beginResize: beginPanelResize,
    resetPanel: resetPanelWidth,
    setPanelWidths,
  } = usePanelResize({
    shouldSkipPersistence: () => skipGlobalLayoutPersistenceRef.current,
    onAutoHide: (panel) => {
      if (panel === "nav") setLeftOpen(false);
      else setRightOpen(false);
    },
    onEdgeRestore: (panel) => {
      if (panel === "nav") setLeftOpen(true);
      else setRightOpen(true);
    },
    onResizeEnd: () => panelResizeReleaseRef.current(),
  });
  const workspaceHistoryReplayQueueRef = useRef<Promise<void>>(Promise.resolve());
  const workspaceHistoryReplayEpochRef = useRef(0);
  const workspaceTabTransitionRef = useRef(0);
  const [workspaceNavigationPending, setWorkspaceNavigationPending] =
    useState(false);
  const [navHistoryUi, setNavHistoryUi] = useState({
    canBack: false,
    canForward: false,
  });

  // Tags
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [activeTagId, setActiveTagId] = useState<string | null>(null);
  const tagBranch = useMemo(() => {
    if (!activeTagId) return;
    const name = resolveTagScope(tags, activeTagId)?.name;
    if (!name || !tags.some(tag => tag.name.startsWith(name + "/"))) return;
    return tags.find(tag => tag.name === name);
  }, [tags, activeTagId]);

  // Collections
  const [collections, setCollections] = useState<CollectionSummary[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(
    null,
  );
  const [collectionRecursive, setCollectionRecursive] = useState(true);
  const collectionRecursiveRef = useRef(collectionRecursive);
  // REQ-FOLDER-009: folder browse/search recurse only when explicitly enabled.
  const [folderRecursive, setFolderRecursive] = useState(false);
  const folderRecursiveRef = useRef(folderRecursive);
  const [folderRecursivePrefs, setFolderRecursivePrefs] = useState(() =>
    loadFolderRecursivePreferences(),
  );
  const [showFolderCardsWhenRecursive, setShowFolderCardsWhenRecursive] =
    useState(
      () => loadFolderBrowseCardPreferences().showWhenRecursive,
    );
  // Serpent-b8a853: one-time feature hints for hidden UI affordances share a
  // global switch (Settings → Feature hints) and per-key "seen" marks.
  const [featureHintPrefs, setFeatureHintPrefs] = useState(() =>
    loadFeatureHintPreferences(),
  );
  // Linked-folder "new user" hint: after adding a normal folder, briefly pulse
  // the sidebar 导入链接文件夹 entry. Dismissed permanently by hovering it
  // >0.5s or by actually importing a linked folder.
  const [linkedFolderHintActive, setLinkedFolderHintActive] = useState(false);
  const linkedFolderHintStopTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const linkedFolderHintHoverTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const includeSubfoldersHoverTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const linkedFolderAddHintEligible =
    shouldShowLinkedFolderAddHint({
      hintsEnabled: isFeatureHintEnabled(featureHintPrefs),
      alreadyDismissed: hasFeatureHintBeenShown(
        featureHintPrefs,
        LINKED_FOLDER_ADD_HINT_KEY,
      ),
      hasLinkedFolders: linkedFolders.length > 0,
    });
  useEffect(
    () => () => {
      if (linkedFolderHintStopTimerRef.current) {
        clearTimeout(linkedFolderHintStopTimerRef.current);
      }
      if (linkedFolderHintHoverTimerRef.current) {
        clearTimeout(linkedFolderHintHoverTimerRef.current);
      }
      if (includeSubfoldersHoverTimerRef.current) {
        clearTimeout(includeSubfoldersHoverTimerRef.current);
      }
    },
    [],
  );
  useEffect(() => {
    const onChanged = (): void => {
      setShowFolderCardsWhenRecursive(
        loadFolderBrowseCardPreferences().showWhenRecursive,
      );
    };
    window.addEventListener(FOLDER_BROWSE_CARD_PREFERENCES_CHANGED, onChanged);
    return () => {
      window.removeEventListener(
        FOLDER_BROWSE_CARD_PREFERENCES_CHANGED,
        onChanged,
      );
    };
  }, []);
  // Hovering a highlighted affordance for >0.5s dismisses that hint
  // permanently (shared "all highlights" rule, Serpent-b8a853).
  const linkedFolderHintShow =
    linkedFolderHintActive && linkedFolderAddHintEligible;
  const beginLinkedFolderHintHover = (): void => {
    linkedFolderHintHoverTimerRef.current = setTimeout(() => {
      linkedFolderHintHoverTimerRef.current = null;
      setLinkedFolderHintActive(false);
      if (linkedFolderHintStopTimerRef.current) {
        clearTimeout(linkedFolderHintStopTimerRef.current);
        linkedFolderHintStopTimerRef.current = null;
      }
      const next = withFeatureHintShown(
        featureHintPrefs,
        LINKED_FOLDER_ADD_HINT_KEY,
      );
      setFeatureHintPrefs(next);
      saveFeatureHintPreferences(next);
    }, 500);
  };
  const endLinkedFolderHintHover = (): void => {
    if (linkedFolderHintHoverTimerRef.current) {
      clearTimeout(linkedFolderHintHoverTimerRef.current);
      linkedFolderHintHoverTimerRef.current = null;
    }
  };
  const [collectionEditor, setCollectionEditor] = useState<{
    collectionId: string;
    description: string;
    coverAssetId: string;
  } | null>(null);
  const [draggedCollectionId, setDraggedCollectionId] = useState<string | null>(
    null,
  );
  const [draggedMemberId, setDraggedMemberId] = useState<string | null>(null);

  // Smart collections
  const [smartCollections, setSmartCollections] = useState<
    SmartCollectionSummary[]
  >([]);
  const [activeSmartCollectionId, setActiveSmartCollectionId] = useState<
    string | null
  >(null);
  const [searchValue, setSearchValue] = useState("");
  const lastValidSearchQueryRef = useRef<{ scope: string; query: ReturnType<typeof parseSearchExpression> } | null>(null);
  const lastValidFolderSearchQueryRef = useRef<{ scope: string; query: ReturnType<typeof parseSearchExpression> } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [storedSearchHistory, setStoredSearchHistory] = useState<{
    libraryId: string;
    queries: string[];
  } | null>(null);
  const [searchHistoryOpen, setSearchHistoryOpen] = useState(false);
  const searchHistoryDismissedUntilInputRef = useRef(false);
  const [searchHistoryActiveIndex, setSearchHistoryActiveIndex] = useState(-1);
  const searchHistoryLibraryId = library?.libraryId ?? null;
  const searchHistory =
    searchHistoryLibraryId === null
      ? []
      : storedSearchHistory?.libraryId === searchHistoryLibraryId
        ? storedSearchHistory.queries
        : readSearchHistory(window.localStorage, searchHistoryLibraryId);
  function publishSearchHistory(queries: string[]) {
    if (!searchHistoryLibraryId) return;
    setStoredSearchHistory({ libraryId: searchHistoryLibraryId, queries });
  }
  const [formatFilter, setFormatFilter] = useState("");
  const [excludeFormatFilter, setExcludeFormatFilter] = useState(false);
  const [colorFilter, setColorFilter] = useState("");
  const [colorSimilarity, setColorSimilarity] = useState(
    () => loadColorFilterPreferences().similarity,
  );
  const [colorFilterPrefs, setColorFilterPrefs] = useState(loadColorFilterPreferences);
  const [excludeColorFilter, setExcludeColorFilter] = useState(false);
  const [tagFilter, setTagFilter] = useState("");
  const [tagFilterExpression, setTagFilterExpression] = useState("");
  const [tagFilterMode, setTagFilterMode] = useState<"selection" | "expression">("expression");
  const [tagFilterLastValidExpression, setTagFilterLastValidExpression] = useState("");
  const [excludeTagFilter, setExcludeTagFilter] = useState(false);
  const [excludedTagFilter, setExcludedTagFilter] = useState("");
  const [includeAiTagFilter, setIncludeAiTagFilter] = useState(true);
  // Serpent-eaxs: tag-management AND search ("包含 N 个标签") splits the tag
  // names into separate clauses (clauses are ANDed; values within one clause
  // are ORed). Any explicit filter-bar edit resets this to "any".
  const [tagFilterMatch, setTagFilterMatch] = useState<"any" | "all">("any");
  const [ratingFilter, setRatingFilter] = useState("");
  const [excludeRatingFilter, setExcludeRatingFilter] = useState(false);
  const [includeAiRatingFilter, setIncludeAiRatingFilter] = useState(true);
  const [favoriteFilter, setFavoriteFilter] = useState<"any" | "yes" | "no">(
    "any",
  );
  const [sourceUrlFilter, setSourceUrlFilter] = useState<"any" | "yes" | "no">(
    "any",
  );
  const [availabilityFilter, setAvailabilityFilter] = useState<
    "any" | "available" | "missing"
  >("any");
  const [excludeAvailabilityFilter, setExcludeAvailabilityFilter] =
    useState(false);
  const [widthRange, setWidthRange] = useState({
    min: "",
    max: "",
    exclude: false,
  });
  const [heightRange, setHeightRange] = useState({
    min: "",
    max: "",
    exclude: false,
  });
  const [aspectRatioRange, setAspectRatioRange] = useState({
    min: "",
    max: "",
    exclude: false,
  });
  /** Shape/aspect preset OR ranges (Serpent-gp4). */
  const [aspectRatioRanges, setAspectRatioRanges] = useState<
    Array<{ min: string; max: string }>
  >([]);
  // REQ-FILTER-010: resolution buckets filter on the longer edge (long_edge).
  const [longEdgeRange, setLongEdgeRange] = useState({
    min: "",
    max: "",
    exclude: false,
  });
  const [dateFilter, setDateFilter] = useState<AssetDateFilterValue | null>(null);
  const [durationRange, setDurationRange] = useState({
    min: "",
    max: "",
    exclude: false,
  });
  const [sortField, setSortField] = useState<SortDefinition["field"]>(
    () => loadBrowseSortPreferences().field,
  );
  const [sortOrder, setSortOrder] = useState<SortDefinition["order"]>(
    () => loadBrowseSortPreferences().order,
  );
  const [searchSortField, setSearchSortField] = useState<SearchSortField>(
    () => loadSearchSortPreferences().field,
  );
  const [searchSortOrder, setSearchSortOrder] = useState<SortDefinition["order"]>(
    () => loadSearchSortPreferences().order,
  );
  const lastSearchSortRef = useRef({
    field: searchSortField,
    order: searchSortOrder,
  });
  /** Serpent-hm28: null = normal sort; otherwise client shuffle seed. */
  const [shuffleSeed, setShuffleSeed] = useState<number | null>(null);
  const [searchOffset, setSearchOffset] = useState(0);
  const [searchTotal, setSearchTotal] = useState<number | null>(null);
  const [filteredFolderCountRefreshToken, setFilteredFolderCountRefreshToken] = useState(0);
  const [searchSnippets, setSearchSnippets] = useState<Map<string, string>>(
    new Map(),
  );
  // Serpent-b8a853: one-time hint for the include-subfolders icon. The hint
  // key is per (library, folder scope); the actual flash decision needs the
  // browse canvas mode (folders-only = child-folder cards but zero direct
  // assets) which is computed below with browseCanvasBodyLayout.
  const recursiveHintKey =
    library && assetScope !== "all" && assetScope !== "root"
      ? recursiveSubfoldersHintKey(library.libraryId, assetScope)
      : null;
  const { open: openContextMenu, close: closeContextMenu } =
    useContextMenu();
  const hadDiscoveryInput = useRef(false);
  const skipDiscoveryReloadSignatureRef = useRef<string | null>(null);
  const lastAppliedWorkspaceBrowseStateRef = useRef<{
    tabId: string | null;
    state: WorkspaceTabBrowseState;
  } | null>(null);
  // Auto-search requests can resolve out of order while the user is still
  // typing. Only the newest first-page request may replace the canvas.
  const searchRequestGenerationRef = useRef(0);
  // Browse loads can overlap a destructive folder mutation. An older request
  // may then reject with FOLDER_NOT_FOUND after the UI has already navigated
  // away from that scope. Ignore every result (including errors) from a load
  // generation that is no longer current so stale reads cannot cover the
  // undoable mutation receipt with a misleading error toast.
  const contentLoadGenerationRef = useRef(0);
  const libraryViewSessionRef = useRef<LibraryViewSession>({
    libraryId: null,
    generation: 0,
  });
  const navigationHydrationAbortRef = useRef<AbortController | null>(null);
  const folderMutationRefreshAbortRef = useRef<AbortController | null>(null);
  const folderMutationProjectionGateRef = useRef(new FolderMutationProjectionGate());
  const pendingLibraryCloseFencesRef = useRef(new Map<string, Set<number>>());
  const localAssetRemovalGenerationRef = useRef(0);

  const cancelPendingLibraryReads = useCallback(() => {
    contentLoadGenerationRef.current += 1;
    navigationHydrationAbortRef.current?.abort();
    navigationHydrationAbortRef.current = null;
    folderMutationRefreshAbortRef.current?.abort();
    folderMutationRefreshAbortRef.current = null;
  }, []);
  useEffect(() => () => {
    folderMutationRefreshAbortRef.current?.abort();
    folderMutationRefreshAbortRef.current = null;
  }, []);
  const beginLibraryTransition = useCallback(() => {
    cancelPendingLibraryReads();
    const next = invalidateLibraryViewSession(libraryViewSessionRef.current);
    libraryViewSessionRef.current = next;
    return next;
  }, [cancelPendingLibraryReads]);
  const activateLibraryView = useCallback(
    (libraryId: string) => {
      cancelPendingLibraryReads();
      const next = advanceLibraryViewSession(
        libraryViewSessionRef.current,
        libraryId,
      );
      libraryViewSessionRef.current = next;
      return next;
    },
    [cancelPendingLibraryReads],
  );
  const ensureLibraryView = useCallback(
    (libraryId: string): LibraryViewSessionToken | null => {
      const current = libraryViewSessionRef.current;
      if (current.libraryId === libraryId) {
        return {
          libraryId,
          generation: current.generation,
        };
      }
      // A stale callback can retain the previous library object for several
      // awaits. Never let that callback reactivate its old identity after a
      // newer library has been published; only bootstrap an identity while
      // the renderer has no library ref yet.
      if (libraryRef.current !== null) return null;
      const next = activateLibraryView(libraryId);
      return {
        libraryId,
        generation: next.generation,
      };
    },
    [activateLibraryView],
  );
  const isCurrentLibraryView = useCallback(
    (token: LibraryViewSessionToken) =>
      isCurrentLibraryViewSession(libraryViewSessionRef.current, token),
    [],
  );
  const markLibraryClosePending = useCallback((libraryId: string): number => {
    const generation = libraryViewSessionRef.current.generation;
    const pending = pendingLibraryCloseFencesRef.current.get(libraryId) ?? new Set<number>();
    pending.add(generation);
    pendingLibraryCloseFencesRef.current.set(libraryId, pending);
    return generation;
  }, []);
  const clearLibraryClosePending = useCallback(
    (libraryId: string, generation: number) => {
      const pending = pendingLibraryCloseFencesRef.current.get(libraryId);
      if (!pending) return;
      pending.delete(generation);
      if (pending.size === 0) {
        pendingLibraryCloseFencesRef.current.delete(libraryId);
      }
    },
    [],
  );
  const reloadCurrentContentRef = useRef<typeof reloadCurrentContent>(
    async () => undefined,
  );
  const loadAiContentForAssetRef = useRef<(assetId: string) => Promise<void>>(
    async () => undefined,
  );
  const refreshAfterAiRef = useRef<(assetId: string) => Promise<void>>(
    async () => undefined,
  );

  // Metadata editor
  const [assetMetadata, setAssetMetadata] =
    useState<AssetMetadataResult | null>(null);
  const [extractedMetadataRefreshKey, setExtractedMetadataRefreshKey] =
    useState(0);
  const [versionConflict, setVersionConflict] = useState(false);
  const selectedAssetIdRef = useRef(selectedAssetId);
  useEffect(() => {
    selectedAssetIdRef.current = selectedAssetId;
  }, [selectedAssetId]);
  const metadataByAssetRef = useRef(new Map<string, AssetMetadataResult>());
  const metadataConflictAssetIdsRef = useRef(new Set<string>());
  // Pending edit values
  const [editDescription, setEditDescription] = useState("");
  const [editRating, setEditRating] = useState(0);
  const [editFavorite, setEditFavorite] = useState(false);
  const [editSourceUrl, setEditSourceUrl] = useState("");
  const [editAuthor, setEditAuthor] = useState("");
  // REQ-SELECT-004: UE-style multi-select Inspector model (null when <2 selected).
  const selectedAssetIdsRef = useRef(selectedAssetIds);
  useEffect(() => {
    selectedAssetIdsRef.current = selectedAssetIds;
  }, [selectedAssetIds]);

  // Inline collection editors
  const [showCollectionInput, setShowCollectionInput] = useState(false);
  const [collectionInputValue, setCollectionInputValue] = useState("");
  const [newCollectionParentId, setNewCollectionParentId] = useState<
    string | null
  >(null);
  const [inlineCollectionRename, setInlineCollectionRename] = useState<{
    collectionId: string;
    value: string;
  } | null>(null);
  const [renameTarget, setRenameTarget] =
    useState<OrganizationRenameTarget | null>(null);

  // Trash / Delete / Relink state
  const [showTrash, setShowTrash] = useState(false);
  showTrashLiveRef.current = showTrash;
  useEffect(() => {
    if (!showTrash) {
      queueMicrotask(() => setTrashBrowseTombstoneId(null));
    }
  }, [showTrash]);
  const [showTagManagement, setShowTagManagement] = useState(false);
  const [activePluginSidebarViewId, setActivePluginSidebarViewId] = useState<string | null>(null);
  const activePluginSidebarViewIdRef = useRef(activePluginSidebarViewId);
  activePluginSidebarViewIdRef.current = activePluginSidebarViewId;
  const dirtyPluginViews = useDirtyPluginViews();
  const [unsavedPluginPrompt, setUnsavedPluginPrompt] = useState<{
    label: string;
    saving: boolean;
    entry: DirtyPluginViewEntry;
    resolve: (decision: "save" | "discard" | "cancel") => void;
  } | null>(null);
  const [trashedAssets, setTrashedAssets] = useState<AssetSummary[]>([]);
  const [trashedAssetCount, setTrashedAssetCount] = useState(0);

  // Serpent-ws4k: paginated browse/search loading. First pages render
  // immediately; a scroll sentinel appends the next page; select-all/invert
  // resolve the full scope id set on demand (idsOnly).
  const browsePagination = useBrowsePagination({
    api: api ?? null,
    setAssets,
    setTrashedAssets,
    setBrowseLayout,
    setVirtualBrowseLayout,
    setSearchTotal,
    setSearchOffset,
    setSearchSnippets,
    onLoadMoreFailed: () =>
      setError(t("toast.loadMoreFailed")),
  });
  // All controller members are stable useCallback identities; destructure so
  // downstream useCallback deps do not churn every render.
  const {
    beginPage: beginBrowsePage,
    ensureVisibleRange: ensureBrowseVisibleRange,
    ensureVisibleIndices: ensureBrowseVisibleIndices,
    fetchScopeAssetIds: fetchBrowseScopeAssetIds,
    searchFilenamePrefix: searchBrowseFilenamePrefix,
    removeLocally: removeLocallyFromBrowse,
    applyGeometryPatches: applyBrowseGeometryPatches,
    applyPreviewPatches: applyBrowsePreviewPatches,
    reset: resetBrowsePagination,
  } = browsePagination;
  function resetBrowsePaginationPreservingVisibleLayout() {
    const previousLayout = browseLayout;
    const previousVirtualLayout = virtualBrowseLayout;
    resetBrowsePagination();
    setBrowseLayout(previousLayout);
    setVirtualBrowseLayout(previousVirtualLayout);
  }
  const applyBrowseGeometryPatchesRef = useRef(applyBrowseGeometryPatches);
  applyBrowseGeometryPatchesRef.current = applyBrowseGeometryPatches;
  const applyBrowsePreviewPatchesRef = useRef(applyBrowsePreviewPatches);
  applyBrowsePreviewPatchesRef.current = applyBrowsePreviewPatches;

  const {
    multiEdit,
    rebuildAndApplyMultiEdit,
    saveMetadataForSelection,
    batchSetRatingForSelection,
  } = useInspectorMultiEdit({
    api: api ?? null,
    library,
    selectedAssetIds,
    selectedAssetIdRef,
    metadataByAssetRef,
    metadataConflictAssetIdsRef,
    setEditDescription,
    setEditRating,
    setEditFavorite,
    setEditSourceUrl,
    setEditAuthor,
    setAssetMetadata,
    setAssets,
    setTrashedAssets,
    setNotice,
    setError,
    syncBrowseFilterMembershipRef,
  });
  // Serpent-c9r3: bridge the multi-edit rebuilder into the ai.content.cleared
  // event effect (whose deps intentionally exclude it) via a ref, matching the
  // reloadCurrentContentRef / refreshAfterAiRef pattern.
  const rebuildAndApplyMultiEditRef = useRef<(ids: string[]) => void>(
    () => undefined,
  );

  const [restoreDialog, setRestoreDialog] = useState<{
    assetIds: string[];
    target: "original" | "root" | string;
    conflictStrategy: "keep-both" | "replace" | "skip";
  } | null>(null);
  const [moveDialog, setMoveDialog] = useState<{
    assetIds: string[];
    folderIds: string[];
    targetFolderId: string | null;
    conflictStrategy: "keep-both" | "replace" | "skip";
  } | null>(null);
  const [operationHistory, setOperationHistory] = useState<HistoryStatus | null>(null);
  const canvasTypeaheadTimerRef = useRef<number | undefined>(undefined);
  const canvasTypeaheadRequestRef = useRef(0);
  const [editableTextFocused, setEditableTextFocused] = useState(false);
  useEffect(() => {
    const update = (target: EventTarget | null) => {
      setEditableTextFocused(isEditableTextTarget(target));
    };
    const onFocusIn = (event: FocusEvent) => update(event.target);
    const onFocusOut = (event: FocusEvent) => {
      if (isEditableTextTarget(event.relatedTarget)) {
        update(event.relatedTarget);
        return;
      }
      // A modal may remove its focused input without focusing another element.
      // Read activeElement after the browser completes that focus transition.
      queueMicrotask(() => update(document.activeElement));
    };
    update(document.activeElement);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, []);
  const refreshOperationHistory = useCallback(async () => {
    if (!api || !library) {
      setOperationHistory(null);
      return;
    }
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const result = await api.getOperationHistoryStatus({ libraryId: targetLibraryId });
    if (result.ok && isCurrentLibraryView(viewSession)) {
      setOperationHistory(result.value);
    }
  }, [api, ensureLibraryView, isCurrentLibraryView, library]);
  useEffect(() => {
    const refreshTimer = window.setTimeout(() => {
      void refreshOperationHistory();
    }, 0);
    return () => window.clearTimeout(refreshTimer);
  }, [refreshOperationHistory]);
  const [imageSequenceDialog, setImageSequenceDialog] = useState<{
    assetIds: string[];
    mode: "create" | "update";
    sequenceId?: string;
    frameCount?: number;
    fps: number;
    submitting: boolean;
    error: string | null;
  } | null>(null);
  const [batchRelinkPreview, setBatchRelinkPreview] =
    useState<BatchRelinkPreviewSession | null>(null);
  const [batchRelinkKeepMetadata, setBatchRelinkKeepMetadata] = useState(true);

  // Export / Import state
  const [exportProgress, setExportProgress] =
    useState<ExportProgressEvent | null>(null);
  const exportProgressRef = useRef(exportProgress);
  exportProgressRef.current = exportProgress;
  const exportStartedAtRef = useRef<number | null>(null);
  const [fileBatch, setFileBatch] = useState<FileBatchProgressEvent | null>(null);
  const [importProgress, setImportProgress] =
    useState<ImportProgressEvent | null>(null);
  const importProgressRef = useRef(importProgress);
  importProgressRef.current = importProgress;
  const importRpcDepthRef = useRef(0);
  const importOverlayDismissedRef = useRef(false);
  const activeImportIdRef = useRef<string | null>(null);
  const [importRpcInFlight, setImportRpcInFlight] = useState(false);
  const [importOverlayDismissed, setImportOverlayDismissed] = useState(false);
  const beginImportRpc = useCallback(() => {
    importRpcDepthRef.current += 1;
    importOverlayDismissedRef.current = false;
    setImportOverlayDismissed(false);
    setImportRpcInFlight(true);
  }, []);
  const endImportRpc = useCallback(() => {
    importRpcDepthRef.current = Math.max(0, importRpcDepthRef.current - 1);
    if (importRpcDepthRef.current === 0) {
      addRetiredImportId(
        retiredImportIdsRef.current,
        importProgressRef.current?.importId ?? activeImportIdRef.current,
      );
      activeImportIdRef.current = null;
      setImportProgress(null);
      importOverlayDismissedRef.current = false;
      setImportOverlayDismissed(false);
      setImportRpcInFlight(false);
    }
  }, []);
  const runCurrentImportRpc = useCallback(
    <T,>(work: () => Promise<T>): Promise<T> => runImportRpc(
      { begin: beginImportRpc, end: endImportRpc },
      work,
    ),
    [beginImportRpc, endImportRpc],
  );
  const dismissImportOverlay = useCallback(() => {
    const importId = importProgressRef.current?.importId;
    addRetiredImportId(retiredImportIdsRef.current, importId);
    importOverlayDismissedRef.current = true;
    setImportOverlayDismissed(true);
  }, []);
  const importAwaitingUserDecisionRef = useRef(false);
  const importInterruptRef = useRef<"abandon" | "stop" | null>(null);
  const [importInterrupt, setImportInterrupt] = useState<"abandon" | "stop" | null>(
    null,
  );
  const [deleteProgress, setDeleteProgress] =
    useState<DeleteProgressEvent | null>(null);
  const [libraryTransferKind, setLibraryTransferKind] = useState<LibraryTransferKind>("import");
  const [libraryTransferName, setLibraryTransferName] = useState("");

  // REQ-PREF-001: browse-area general settings panel (theme/language/canvas).
  const [appSettingsOpen, setAppSettingsOpen] = useState(false);
  const [appSettingsCategory, setAppSettingsCategory] =
    useState<AppSettingsCategoryId>("general");
  const [requestedPluginSettings, setRequestedPluginSettings] = useState<{
    pluginId: string;
    nonce: number;
  } | null>(null);
  const [onlineLinkDialog, setOnlineLinkDialog] = useState<{
    open: boolean;
    initialUrl: string;
    initialTitle: string;
    folderId: string | null;
    busy: boolean;
  }>({ open: false, initialUrl: "", initialTitle: "", folderId: null, busy: false });
  const [pluginContributionEpoch, setPluginContributionEpoch] = useState(0);
  const pluginContributionRefreshKey = `${appSettingsOpen ? "settings" : "browse"}:${pluginContributionEpoch}`;
  const pluginSidebarRefreshKey = pluginContributionRefreshKey;
  useEffect(() => {
    const api = (window as RendererWindow).serpent?.plugins;
    if (api?.onContributionsChanged === undefined) return;
    return api.onContributionsChanged(() => {
      setPluginContributionEpoch((current) => current + 1);
    });
  }, []);
  const pluginManagerApi = (window as RendererWindow).serpent?.plugins;
  const pluginSidebarViews = usePluginSidebarViews(
    (window as RendererWindow).serpent?.plugins,
    library?.libraryId,
    isPluginSidebarViewsEnabled(library?.libraryId),
    pluginSidebarRefreshKey,
  );
  const activePluginSidebarView = useMemo(
    () => pluginSidebarViews.find((view) => view.id === activePluginSidebarViewId),
    [activePluginSidebarViewId, pluginSidebarViews],
  );
  const pluginSidebarViewState = useMemo(() => ({
    locale,
    activeFolderId: assetScope !== "all" && assetScope !== "root" ? assetScope : null,
  }), [assetScope, locale]);
  const showPluginSidebarView = activePluginSidebarView !== undefined;
  const pluginKeepAliveResetKey = library ? `${library.libraryId}:${pluginContributionEpoch}` : null;
  const activeSidebarKeepAliveKey =
    library && activePluginSidebarView
      ? `${library.libraryId}:${activePluginSidebarView.id}`
      : null;
  const keptSidebarViews = useKeepAliveEntries({
    activeKey: activeSidebarKeepAliveKey,
    activeValue: activePluginSidebarView ?? null,
    resetKey: pluginKeepAliveResetKey,
  });
  const [smartCollectionSettings, setSmartCollectionSettings] =
    useState<SmartCollectionSettingsTarget | null>(null);
  const [appLogOpen, setAppLogOpen] = useState(false);
  const [libraryRecoveryDialogOpen, setLibraryRecoveryDialogOpen] =
    useState(false);
  const [scriptSandboxPreviewOpen, setScriptSandboxPreviewOpen] = useState(false);
  const [findDuplicatesTarget, setFindDuplicatesTarget] = useState<{
    folderId: string | null;
    folderName: string;
  } | null>(null);
  const automationApi = (window as RendererWindow).serpent?.automation;
  const [aboutOpen, setAboutOpen] = useState(false);
  const [releaseNotesAutoOpened, setReleaseNotesAutoOpened] = useState<boolean>(() =>
    consumeStartupReleaseNotesTrigger(SERPENT_VERSION),
  );
  const [releaseNotesOpen, setReleaseNotesOpen] = useState<boolean>(
    releaseNotesAutoOpened,
  );
  const [appUpdateCheck, setAppUpdateCheck] = useState<AppUpdateCheckResult | null>(null);
  const [appUpdateInstall, setAppUpdateInstall] = useState<AppUpdateInstallResult | null>(null);
  const [appUpdateChecking, setAppUpdateChecking] = useState(false);
  const [appUpdateInstalling, setAppUpdateInstalling] = useState(false);
  const [appUpdateProgress, setAppUpdateProgress] = useState<AppUpdateProgress | null>(null);
  const [openSourceLicensesOpen, setOpenSourceLicensesOpen] = useState(false);
  const [librarySettingsOpen, setLibrarySettingsOpen] = useState(false);
  const [librarySettingsInitialCategory, setLibrarySettingsInitialCategory] =
    useState<"general" | "ignore" | "sync" | "ai" | "semantic">("general");
  const [openSyncLibraryOpen, setOpenSyncLibraryOpen] = useState(false);
  const [returnToOpenSyncLibrary, setReturnToOpenSyncLibrary] = useState(false);
  const [aiConfigDirty, setAiConfigDirty] = useState(false);
  const appSettingsRequestCloseRef = useRef<(() => void) | null>(null);
  const librarySettingsRequestCloseRef = useRef<(() => void) | null>(null);
  const [gitignoreContent, setGitignoreContent] = useState("");
  /** 同步传输进度（手动/自动），供资源库设置同步页显示进度条与速度。 */
  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent | null>(null);
  const syncProgressRef = useRef(syncProgress);
  syncProgressRef.current = syncProgress;
  /** 当前库的同步绑定状态（库切换器 link/link-off 图标）。 */
  const [syncBindingStatus, setSyncBindingStatus] = useState<"none" | "disabled" | "enabled">("none");
  const [syncLastError, setSyncLastError] = useState<string | null>(null);
  const [dismissedOfflineLinkedId, setDismissedOfflineLinkedId] = useState<string | null>(null);
  const [recheckingOfflineLinked, setRecheckingOfflineLinked] = useState(false);
  const [jobsBannerCollapsed, setJobsBannerCollapsed] = useState(false);
  /** 本次同步是否发生过实际传输（完成音、Inspector 重拉仍用；不再弹 toast）。 */
  const syncRunNotifiedRef = useRef(false);
  const syncRunStartedAtRef = useRef<number | null>(null);
  const [showIgnoredItems, setShowIgnoredItems] = useState(false);
  const loadFolderCoverPickerPage = useCallback(async (query: string, offset: number) => {
    if (!api || !library) return { items: [], total: 0 };
    const result = await api.searchAssets({
      libraryId: library.libraryId,
      query: folderCoverPickerSearchQuery(query),
      filters: [folderCoverPickerImageFilter()],
      limit: FOLDER_COVER_PICKER_PAGE_SIZE,
      offset,
      showIgnored: showIgnoredItems,
    });
    if (!result.ok) throw new LibraryOperationError(result.error);
    const items = result.value.items
      .filter((asset) =>
        asset.mediaType === "image"
        && !asset.deletedAt
        && folderCoverPickerAssetMatches(asset, query))
      .map((asset) => ({
        assetId: asset.assetId,
        displayName: asset.displayName,
        relativeFilePath: asset.relativeFilePath,
        thumbnailArtifactId: asset.thumbnailArtifactId,
        previewRevisionId: asset.previewRevisionId ?? asset.currentRevisionId,
      }));
    return { items, total: result.value.total };
  }, [api, library, showIgnoredItems]);
  const [showMissingLinkedFiles, setShowMissingLinkedFiles] = useState(() =>
    readShowMissingLinkedFiles(globalThis.localStorage),
  );
  const showMissingLinkedPublishRef = useRef<Promise<void>>(Promise.resolve());
  useLayoutEffect(() => {
    showMissingLinkedPublishRef.current = shellApi?.setShowMissingLinkedFiles(showMissingLinkedFiles)
      ?? Promise.resolve();
  }, [shellApi, showMissingLinkedFiles]);
  const [workspaceTabRevealTarget, setWorkspaceTabRevealTarget] = useState<{
    kind: "folder" | "collection";
    id: string;
    requestId: number;
  } | null>(null);
  const workspaceTabRevealRequestRef = useRef(0);
  const pendingWorkspacePreviewRef = useRef<{
    assetId: string;
    viewport: WorkspaceNavViewport;
    isCurrent: () => boolean;
  } | null>(null);
  const pendingWorkspaceTabSelectionRef = useRef<{
    selectedAssetIds: string[];
    selectedAssetId: string | null;
    isCurrent: () => boolean;
  } | null>(null);
  const folderTreeActionsRef = useRef<FolderTreeExpandActions | null>(null);
  const cancelWorkspaceViewportRestoreRef = useRef<(() => void) | null>(null);
  // True while a Back/Forward replay is being applied. Suppresses viewport
  // saving and tab-context capture so the replay neither records a new history
  // step nor overwrites the target's saved viewport (Serpent-b8a853 shared
  // timeline; previously this was a per-tab history identity comparison).
  const workspaceHistoryReplayActiveRef = useRef(false);
  const {
    state: workspaceTabsState,
    historyRef: navHistoryRef,
    selectTab: selectWorkspaceTab,
    addTab: addWorkspaceTab,
    closeTab: closeWorkspaceTab,
    closeOtherTabs: closeOtherWorkspaceTabs,
    reopenClosedTab: reopenClosedWorkspaceTab,
    canReopenClosedTab,
    moveTab: moveWorkspaceTab,
    extractTransferableTab,
    detachTabForTransfer,
    insertTransferredTab,
    replaceInitialTransferredTab,
    resetTabs: resetWorkspaceTabs,
    restoreTabs: restoreWorkspaceTabs,
    saveActiveContext: saveWorkspaceTabContext,
    syncActiveTabLocation: syncActiveWorkspaceTabLocation,
    setActiveTabLocationImmediate: setActiveWorkspaceTabLocationImmediate,
    beginNavigation: beginWorkspaceTabNavigation,
    isNavigationCurrent: isWorkspaceTabNavigationCurrent,
    activateRenderSnapshotLibrary,
    getRenderSnapshot: getWorkspaceRenderSnapshot,
  } = useWorkspaceTabsController({
    beginTransition: beginWorkspaceNavigation,
    captureContext: captureWorkspaceTabContext,
    restoreTab: restoreWorkspaceTabSession,
    restoreAll: restoreAllAssetsWorkspaceTab,
    getDefaultBrowseState: () =>
      createDefaultWorkspaceTabBrowseState(sortField, sortOrder),
    onHistoryChanged: (history) => {
      setNavHistoryUi({
        canBack: history.canBack,
        canForward: history.canForward,
      });
    },
    persistTabs: (tabsState) => {
      const libraryId = library?.libraryId;
      if (!libraryId) return;
      writeWorkspaceTabsSession(
        libraryId,
        buildWorkspaceTabsSession(tabsState),
      );
    },
  });
  // Serpent-f74e48: while a text term is present, surface matching folders
  // (name or relative path) as a "Folders" section above the asset grid.
  const searchFolderResults = useMemo(() => {
    if (searchValue.trim() === "") return [];
    const scopeKey = `${library?.libraryId ?? "no-library"}:${workspaceTabsState.activeTabId}`;
    const parsed = parseSearchExpressionDetailed(searchValue);
    const query = parsed.ok
      ? { clauses: [], expression: parsed.expression }
      : lastValidFolderSearchQueryRef.current?.scope === scopeKey
        ? lastValidFolderSearchQueryRef.current.query
        : { clauses: [] };
    if (parsed.ok) lastValidFolderSearchQueryRef.current = { scope: scopeKey, query };
    return resolveSearchFolderResults({
      query,
      folders,
      linkedFolders,
    });
  }, [searchValue, folders, linkedFolders, library?.libraryId, workspaceTabsState.activeTabId]);
  // Serpent-f74e48: fetch the real FolderBrowseEntry (cover previews + counts)
  // for search-matched folders so the reused asset-browser folder cards show
  // the same previews as normal browsing. Enrichment is keyed by the matched
  // ref set so a slow older response never overwrites a newer search.
  const searchFolderMatchKey = searchFolderResults.length
    ? searchFolderResults
        .map((result) => `${result.locationKind}:${result.folderId}`)
        .join("|")
    : null;
  const [searchFolderRealKey, setSearchFolderRealKey] = useState<string | null>(
    null,
  );
  const [searchFolderRealEntries, setSearchFolderRealEntries] = useState<
    FolderBrowseEntry[]
  >([]);
  const searchFolderEntriesKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!api || !library || searchFolderMatchKey === null) return;
    searchFolderEntriesKeyRef.current = searchFolderMatchKey;
    let cancelled = false;
    void api
      .listFolderEntriesByRefs({
        libraryId: library.libraryId,
        refs: searchFolderResults.map((result) => ({
          locationKind: result.locationKind,
          folderId: result.folderId,
        })),
      })
      .then((result) => {
        if (
          !cancelled &&
          result.ok &&
          searchFolderEntriesKeyRef.current === searchFolderMatchKey
        ) {
          setSearchFolderRealKey(searchFolderMatchKey);
          setSearchFolderRealEntries(result.value);
        }
      })
      .catch(() => {
        // Enrichment is best-effort: fall back to the lightweight entries.
      });
    return () => {
      cancelled = true;
    };
  }, [searchFolderMatchKey, searchFolderResults, library, api]);
  const beginBrowsePageClearingSimilar = useCallback(
    (...args: Parameters<typeof beginBrowsePage>) => {
      const definition = args[0];
      if (definition.kind !== "search" || definition.rankedAssetIds === undefined) {
        activeSemanticResultRef.current = null;
      }
      setFindSimilarSource((current) =>
        current
        && definition.kind === "search"
        && definition.similaritySourceAssetId === current.assetId
        && definition.libraryId === current.libraryId
          ? current
          : null,
      );
      return beginBrowsePage(...args);
    },
    [beginBrowsePage],
  );
  useEffect(() => {
    activateRenderSnapshotLibrary(library?.libraryId ?? null);
  }, [activateRenderSnapshotLibrary, library?.libraryId]);
  /**
   * Rebuild the saved tab strip for the library the session restore just opened.
   * The write is explicit: `persistTabs` reads the library from render state,
   * which has not caught up with the library being opened yet.
   */
  const restoreWorkspaceTabsForLibrary = useCallback(
    (libraryId: string) => {
      const restored = restoreWorkspaceTabs(
        readWorkspaceTabsSession(libraryId),
      );
      writeWorkspaceTabsSession(
        libraryId,
        buildWorkspaceTabsSession(restored),
      );
    },
    [restoreWorkspaceTabs],
  );
  const [appLogEntries, setAppLogEntries] = useState<AppLogEntry[]>([]);
  const [appLogLoading, setAppLogLoading] = useState(false);
  const [appLogAutomationCorrelationId, setAppLogAutomationCorrelationId] = useState("");
  const [appLogErrorCode, setAppLogErrorCode] = useState<
    Extract<ReadAppLogResult, { ok: false }>["code"] | null
  >(null);

  async function confirmLibrarySwitch(keepDestinationChoice = false): Promise<boolean> {
    const activity = activeLibrarySwitchActivity({
      uiState: uiStateRef.current,
      importProgress: importProgressRef.current,
      exportProgress: exportProgressRef.current,
      syncProgress: syncProgressRef.current,
      writeOperationInFlight: libraryWriteInFlightRef.current,
    });
    const sourceLibraryId = libraryRef.current?.libraryId;
    const confirmed = activity === null || await requestConfirmation(
      t("shell.librarySwitchWarning"), false, { scopeBound: !keepDestinationChoice },
    );
    return confirmed && (keepDestinationChoice || libraryRef.current?.libraryId === sourceLibraryId);
  }

  function openLibraryChooserFromError(): void {
    dismissFatalAlert();
    void refreshRecentLibraries();
    setOpenLibraryChooserOpen(true);
  }

  const appUpdateApi = (window as RendererWindow).serpent?.appUpdate;

  useEffect(() => {
    if (appUpdateApi?.onDownloadProgress === undefined) return undefined;
    return appUpdateApi.onDownloadProgress((progress) => {
      setAppUpdateProgress(progress);
    });
  }, [appUpdateApi]);

  const checkForAppUpdates = useCallback(async (): Promise<void> => {
    setAppUpdateChecking(true);
    setAppUpdateCheck(null);
    setAppUpdateInstall(null);
    setAppUpdateProgress(null);
    try {
      const result = appUpdateApi === undefined
        ? { ok: false as const, status: "error" as const, code: "service-unavailable" as const }
        : await appUpdateApi.checkForUpdates();
      setAppUpdateCheck(result);
    } catch {
      setAppUpdateCheck({ ok: false, status: "error", code: "network" });
    } finally {
      setAppUpdateChecking(false);
    }
  }, [appUpdateApi]);

  const downloadAndInstallAppUpdate = useCallback(async (): Promise<void> => {
    setAppUpdateInstalling(true);
    setAppUpdateInstall(null);
    setAppUpdateProgress(null);
    try {
      const result = appUpdateApi === undefined
        ? { ok: false as const, status: "error" as const, code: "service-unavailable" as const }
        : await appUpdateApi.downloadAndInstall();
      setAppUpdateInstall(result);
    } catch {
      setAppUpdateInstall({ ok: false, status: "error", code: "download-failed" });
    } finally {
      setAppUpdateInstalling(false);
      setAppUpdateProgress(null);
    }
  }, [appUpdateApi]);

  const cancelAppUpdateDownload = useCallback((): void => {
    appUpdateApi?.cancelDownload();
  }, [appUpdateApi]);

  const openAbout = useCallback(() => {
    setReleaseNotesOpen(false);
    setAboutOpen(true);
    void checkForAppUpdates();
  }, [checkForAppUpdates]);

  const openReleaseNotes = useCallback(() => {
    setAboutOpen(false);
    setReleaseNotesAutoOpened(false);
    setReleaseNotesOpen(true);
  }, []);

  async function refreshAppLog(automationCorrelationId = appLogAutomationCorrelationId): Promise<void> {
    const bridge = (window as RendererWindow).serpent?.shell;
    if (!bridge?.readAppLog) {
      setAppLogEntries([]);
      setAppLogErrorCode("read_failure");
      return;
    }
    setAppLogLoading(true);
    try {
      const correlationId = automationCorrelationId.trim();
      const result = await bridge.readAppLog(correlationId === "" ? undefined : correlationId);
      if (result.ok) {
        setAppLogEntries(result.entries);
        setAppLogErrorCode(null);
      } else {
        setAppLogEntries([]);
        setAppLogErrorCode(result.code);
      }
    } finally {
      setAppLogLoading(false);
    }
  }

  function openAppLog(automationCorrelationId = ""): void {
    setAppSettingsOpen(false);
    setMediaJobsOpen(false);
    setAppLogAutomationCorrelationId(automationCorrelationId);
    setAppLogOpen(true);
    void refreshAppLog(automationCorrelationId);
  }

  function revealAppLog(): void {
    const bridge = (window as RendererWindow).serpent?.shell;
    if (!bridge?.revealAppLog) {
      setError(t("toast.aiRevealLogFailed"));
      return;
    }
    void bridge.revealAppLog().then((result) => {
      if (!result.ok) setError(t("toast.aiRevealLogFailed"));
    });
  }

  // AI analysis state
  const [aiApiFormat, setAiApiFormat] = useState<AiApiFormat>(DEFAULT_AI_API_FORMAT);
  const [aiModel, setAiModel] = useState(DEFAULT_AI_MODELS[DEFAULT_AI_API_FORMAT]);
  const [aiBaseUrl, setAiBaseUrl] = useState("");
  const [aiApiKey, setAiApiKey] = useState("");
  const [aiDraftHasKey, setAiDraftHasKey] = useState(false);
  const [aiHasKey, setAiHasKey] = useState(false);
  const [libraryAiBinding, setLibraryAiBinding] = useState<LibraryAiEffectiveConfig | null>(null);
  const [aiProfiles, setAiProfiles] = useState<Array<{
    id: string;
    name: string;
    apiFormat: AiApiFormat;
    model: string;
    baseUrl: string;
    hasCredential: boolean;
  }>>([]);
  const [aiActiveProfileId, setAiActiveProfileId] = useState<string | null>(null);
  const aiActiveProfileIdRef = useRef<string | null>(null);
  const aiConnectionProbeGenerationRef = useRef(0);
  const updateAiActiveProfileId = useCallback((profileId: string | null) => {
    aiActiveProfileIdRef.current = profileId;
    setAiActiveProfileId(profileId);
  }, []);
  const [aiProfileDraftId, setAiProfileDraftId] = useState<string | null>(null);
  const [aiProfileName, setAiProfileName] = useState("");
  const [aiDescriptionEnabled, setAiDescriptionEnabled] = useState(true);
  const [aiTagsEnabled, setAiTagsEnabled] = useState(true);
  const [aiRatingEnabled, setAiRatingEnabled] = useState(true);
  const [aiForceExistingTags, setAiForceExistingTags] = useState(false);
  const [aiAnalysisSettings, setAiAnalysisSettings] =
    useState<AiAnalysisSettingsWire>(() =>
      toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
    );
  const [aiLanguages, setAiLanguages] = useState<
    Array<"zh-CN" | "en" | "ja" | "ko">
  >(["zh-CN"]);
  const [aiConcurrencyLimit, setAiConcurrencyLimit] = useState(16);
  const [aiMaxAnalysisImageEdgePx, setAiMaxAnalysisImageEdgePx] = useState(2048);
  const [aiAutoAnalyzeEnabled, setAiAutoAnalyzeEnabled] = useState(false);
  const [aiDisclaimerAccepted, setAiDisclaimerAccepted] = useState(false);
  const [aiConnectionState, setAiConnectionState] =
    useState<AiConnectionState>("idle");
  const [aiDraftConnectionState, setAiDraftConnectionState] =
    useState<AiConnectionState>("idle");
  const [aiDraftConnectionReason, setAiDraftConnectionReason] = useState<string | undefined>(undefined);
  const [aiSaveVerifying, setAiSaveVerifying] = useState(false);
  const aiAutoConnectAttemptedRef = useRef(false);
  /** Fingerprint of credentials last proven by a successful probe. */
  const aiVerifiedFingerprintRef = useRef<string | null>(null);
  const aiConfigPersistDraftRef = useRef<AiConfigPersistDraft>({
    apiFormat: DEFAULT_AI_API_FORMAT as AiApiFormat,
    model: DEFAULT_AI_MODELS[DEFAULT_AI_API_FORMAT],
    baseUrl: "",
    apiKey: "",
    hasKey: false,
    descriptionEnabled: true,
    tagsEnabled: true,
    ratingEnabled: true,
    forceExistingTags: false,
    analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
    languages: ["zh-CN"] as Array<"zh-CN" | "en" | "ja" | "ko">,
    concurrencyLimit: 16,
    maxAnalysisImageEdgePx: 2048,
    autoAnalyzeEnabled: false,
    disclaimerAccepted: false,
  });

  useEffect(() => {
    aiConfigPersistDraftRef.current = {
      apiFormat: aiApiFormat,
      model: aiModel,
      baseUrl: aiBaseUrl,
      apiKey: aiApiKey,
      hasKey: aiHasKey,
      descriptionEnabled: aiDescriptionEnabled,
      tagsEnabled: aiTagsEnabled,
      ratingEnabled: aiRatingEnabled,
      forceExistingTags: aiForceExistingTags,
      analysisSettings: aiAnalysisSettings,
      languages: aiLanguages,
      concurrencyLimit: aiConcurrencyLimit,
      maxAnalysisImageEdgePx: aiMaxAnalysisImageEdgePx,
      autoAnalyzeEnabled: aiAutoAnalyzeEnabled,
      disclaimerAccepted: aiDisclaimerAccepted,
    };
  }, [
    aiAnalysisSettings,
    aiApiFormat,
    aiApiKey,
    aiAutoAnalyzeEnabled,
    aiBaseUrl,
    aiConcurrencyLimit,
    aiDescriptionEnabled,
    aiDisclaimerAccepted,
    aiForceExistingTags,
    aiHasKey,
    aiLanguages,
    aiMaxAnalysisImageEdgePx,
    aiModel,
    aiRatingEnabled,
    aiTagsEnabled,
  ]);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const aiAnalyzingRef = useRef(false);
  const [aiProgressBannerVisible, setAiProgressBannerVisible] = useState(true);
  const [aiContent, setAiContent] = useState<{
    assetId: string;
    description?: string;
    tags?: string[];
    rating?: number;
    modelVersion?: string;
  } | null>(null);
  const aiContentRef = useRef(aiContent);
  aiContentRef.current = aiContent;
  /** Description editor is showing AI-layer text (human description empty). */
  const [descriptionIsAi, setDescriptionIsAi] = useState(false);

  const {
    loadMetadata,
    loadAiContentForAsset,
    saveMetadata,
    applyLoadedMetadata,
  } = useInspectorAssetMetadata({
    api: api ?? null,
    library,
    selectedAssetId,
    selectedAssetIdRef,
    selectedAssetIdsRef,
    metadataByAssetRef,
    metadataConflictAssetIdsRef,
    assetMetadata,
    setAssetMetadata,
    setVersionConflict,
    setEditDescription,
    setEditRating,
    setEditFavorite,
    setEditSourceUrl,
    setEditAuthor,
    setDescriptionIsAi,
    aiContentRef,
    setAiContent,
    setAssets,
    setTrashedAssets,
    setNotice,
    setError,
    syncBrowseFilterMembershipRef,
  });

  const handleUpdateSpriteSheet = useCallback(
    async (assetId: string, spriteSheet: SpriteSheetMetadata | null) => {
      if (!library || !api) return;
      const cached = metadataByAssetRef.current.get(assetId);
      let expectedVersion =
        cached?.entityVersion ??
        (assetMetadata?.assetId === assetId ? assetMetadata.entityVersion : undefined);
      if (expectedVersion === undefined) {
        const currentMeta = await api.getAssetMetadata({
          libraryId: library.libraryId,
          assetId,
        });
        if (!currentMeta.ok) {
          setError(currentMeta.error.message);
          return;
        }
        metadataByAssetRef.current.set(assetId, currentMeta.value);
        expectedVersion = currentMeta.value.entityVersion;
      }
      const result = await api.setAssetMetadata({
        libraryId: library.libraryId,
        assetId,
        expectedVersion,
        spriteSheet,
      });
      if (!result.ok) {
        if (result.error.code === "VERSION_CONFLICT") {
          setVersionConflict(true);
        } else {
          setError(result.error.message);
        }
        return;
      }
      const nextSprite = result.value.spriteSheet ?? null;
      metadataByAssetRef.current.set(assetId, result.value);
      if (selectedAssetIdRef.current === assetId) {
        setAssetMetadata(result.value);
        setVersionConflict(false);
      }
      setAssets((prev) =>
        prev.map((item) =>
          item.assetId === assetId ? { ...item, spriteSheet: nextSprite } : item,
        ),
      );
      setTrashedAssets((prev) =>
        prev.map((item) =>
          item.assetId === assetId ? { ...item, spriteSheet: nextSprite } : item,
        ),
      );
      setPreviewAsset((prev) =>
        prev && prev.assetId === assetId
          ? { ...prev, spriteSheet: nextSprite }
          : prev,
      );
    },
    [api, assetMetadata, library, setError],
  );

  const handleSetAssetsSpriteSheet = useCallback(
    async (assetIds: string[], enable: boolean) => {
      if (!library || !api || assetIds.length === 0) return;
      for (const assetId of assetIds) {
        const targetAsset =
          assets.find((item) => item.assetId === assetId) ??
          trashedAssets.find((item) => item.assetId === assetId);
        if (!targetAsset || targetAsset.deletedAt || targetAsset.sequence || !isSpriteEligibleAsset(targetAsset)) {
          continue;
        }
        if (!enable) {
          await handleUpdateSpriteSheet(assetId, null);
          continue;
        }
        const url = sourceSrc(library.libraryId, targetAsset.assetId, targetAsset.currentRevisionId);
        let nextLayout = DEFAULT_SPRITE_SHEET;
        if (url) {
          try {
            nextLayout = await detectSpriteSheetFromImageUrl(url, targetAsset.displayName);
          } catch {
            nextLayout = DEFAULT_SPRITE_SHEET;
          }
        }
        await handleUpdateSpriteSheet(assetId, nextLayout);
      }
    },
    [api, assets, handleUpdateSpriteSheet, library, trashedAssets],
  );

  const analyzingAssetIdRef = useRef<string | null>(null);
  const analyzingBatchSizeRef = useRef(0);
  const aiBatchJobIdsRef = useRef<string[]>([]);
  const aiBatchSkippedCountRef = useRef(0);
  const aiBatchKnownJobsRef = useRef<AiProgressJobUpdate[]>([]);
  const aiBatchCounterBaselineRef = useRef({ succeeded: 0, failed: 0 });
  const lastAiBatchJobIdsRef = useRef<string[]>([]);
  const lastAiBatchAssetIdRef = useRef<string | null>(null);
  const aiBatchStatusRequestRef = useRef(0);
  const refreshAiBatchStatusRef = useRef<() => void>(() => undefined);
  const applyLiveAiProgressRef = useRef<(event: {
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    changedJobs?: AiProgressJobUpdate[];
  }) => void>(() => undefined);
  const [aiBatchProgress, setAiBatchProgress] =
    useState<AiBatchProgressSnapshot | null>(null);
  const [aiUiPrefs, setAiUiPrefs] = useState<AiUiPreferences>(() =>
    loadAiUiPreferences(),
  );
  const [aiAnalysisEnabled, setAiAnalysisEnabled] = useState<boolean>(() =>
    loadAiAnalysisEnabled(),
  );
  const [importValidated, setImportValidated] =
    useState<ImportValidatedResult | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [importLibraryChooserOpen, setImportLibraryChooserOpen] =
    useState(false);
  const [openLibraryChooserOpen, setOpenLibraryChooserOpen] = useState(false);

  // Thumbnail / Preview state
  const [previewAsset, setPreviewAsset] = useState<AssetSummary | null>(null);
  const pluginFormatViewers = usePluginFormatViewers(
    (window as RendererWindow).serpent?.plugins,
    library?.libraryId,
    Boolean(library),
    pluginContributionRefreshKey,
  );
  const pluginFormatFilters = usePluginFormatFilters(
    (window as RendererWindow).serpent?.plugins,
    library?.libraryId,
    Boolean(library),
    pluginContributionRefreshKey,
    locale,
  );
  const matchedFormatViewerForPreview = useMemo(
    () =>
      previewAsset !== null
        ? findFormatViewerForAsset(
            pluginFormatViewers,
            previewAsset.relativeFilePath || previewAsset.displayName,
          )
        : undefined,
    [pluginFormatViewers, previewAsset],
  );
  const previewUsesFormatViewer = matchedFormatViewerForPreview !== undefined;
  const activeFormatViewerKeepAliveKey =
    library && previewAsset && matchedFormatViewerForPreview
      ? `${library.libraryId}:${previewAsset.assetId}:${matchedFormatViewerForPreview.id}`
      : null;
  const activeFormatViewerKeepAliveValue = useMemo(
    () =>
      previewAsset && matchedFormatViewerForPreview
        ? { asset: previewAsset, view: matchedFormatViewerForPreview }
        : null,
    [matchedFormatViewerForPreview, previewAsset],
  );
  const keptFormatViewers = useKeepAliveEntries({
    activeKey: activeFormatViewerKeepAliveKey,
    activeValue: activeFormatViewerKeepAliveValue,
    resetKey: pluginKeepAliveResetKey,
  });
  const previewUsesFormatViewerRef = useRef(previewUsesFormatViewer);
  useLayoutEffect(() => {
    previewUsesFormatViewerRef.current = previewUsesFormatViewer;
  }, [previewUsesFormatViewer]);
  // Keep the browse surface visually hidden while the viewer close path
  // restores its scroll anchor. Revealing the grid before the two-frame
  // restoration causes a one-frame flash and can make Chromium paint at the
  // top of the canvas during a rapid open/close.
  const [previewRestoring, setPreviewRestoring] = useState(false);
  const [previewCanvasReady, setPreviewCanvasReady] = useState(false);
  const tabImages = useViewerTabImages(
    `${library?.libraryId ?? ""}:${libraryViewSessionRef.current.generation}`,
    workspaceTabsState,
    previewAsset?.assetId,
  );
  const previewModalRef = useRef<AssetPreviewModalHandle>(null);
  // REQ-CANVAS-019: read synchronously inside the canvas ResizeObserver
  // callback (which is created once and does not close over fresh state)
  // to skip the reflow-anchor logic while the viewer hides the canvas.
  const previewAssetRef = useRef<AssetSummary | null>(null);
  const previewOpenedWithEnterRef = useRef(false);
  const previewRestoringRef = useRef(false);
  useLayoutEffect(() => {
    previewAssetRef.current = previewAsset;
  }, [previewAsset]);
  // Serpent-njoy: owned here (not inside AssetPreviewModal, which remounts
  // per-asset via `key`) so switching assets never resets idle by itself.
  // While preview is open, any keyboard/pointer/wheel input wakes chrome;
  // `wakeViewerChrome` also runs when the viewer first opens.
  const {
    idle: viewerChromeIdle,
    onActivity: onViewerChromeActivity,
    wake: wakeViewerChrome,
  } = useViewerChromeIdle(undefined, Boolean(previewAsset));
  const [canvasPrefs, setCanvasPrefs] = useState<CanvasPreferences>(() =>
    loadCanvasPreferences(),
  );
  const syncCardAssetIds = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    };
    for (const asset of assets) push(asset.assetId);
    for (const entry of browseLayout) push(entry.assetId);
    return ids;
  }, [assets, browseLayout]);
  const syncCardStatuses = useSyncCardStatuses({
    api,
    libraryId: library?.libraryId,
    bound: syncBindingStatus !== "none",
    showBadges: canvasPrefs.fields.badgeSync !== false && syncBindingStatus !== "none",
    assetIds: syncCardAssetIds,
    syncing: Boolean(
      syncProgress
      && syncProgress.phase !== "complete"
      && syncProgress.filesTotal > 0,
    ),
  });
  const [imageSequencePrefs, setImageSequencePrefs] = useState(() =>
    loadImageSequencePreferences(),
  );
  const [viewerChromePrefs, setViewerChromePrefs] = useState(() =>
    loadViewerChromePreferences(),
  );
  // Hover live previews (audio/video) carry the viewer volume preference over.
  const {
    volume: viewerVolume,
    muted: viewerVolumeMuted,
  } = useViewerVolume(false);
  const assetViewMode = canvasPrefs.viewMode;
  const assetCardSize = canvasPrefs.cardSize;
  const [canvasWidthPx, setCanvasWidthPx] = useState(0);
  const [folderCanvasContentWidthPx, setFolderCanvasContentWidthPx] = useState(0);
  const cardSizeStops = useMemo(
    () => assetViewMode === "masonry" ? masonryStops(masonryGridWidth || canvasWidthPx) : enumerateDiscreteCardSizes(canvasWidthPx),
    [assetViewMode, masonryGridWidth, canvasWidthPx],
  );
  // Serpent-l67w: folder cards share the flush masonry column width so the
  // folder row lines up with waterfall columns (raw slider size can leave
  // leftover that `1fr` columns absorb).
  const folderCardWidthPx = useMemo(
    () =>
      masonryAlignedFolderWidthPx(
        Math.max(
          0,
          folderCanvasContentWidthPx - FOLDER_CARD_ROW_INLINE_PADDING_PX * 2,
        ),
        assetCardSize,
      ),
    [assetCardSize, folderCanvasContentWidthPx],
  );
  const workspaceCanvasRef = useRef<HTMLDivElement>(null);
  const previewScrollHoldTimerRef = useRef<number | null>(null);
  const lastPreviewRestoredTopRef = useRef(0);
  const clearPreviewScrollHold = useCallback(() => {
    if (previewScrollHoldTimerRef.current !== null) {
      window.clearTimeout(previewScrollHoldTimerRef.current);
      previewScrollHoldTimerRef.current = null;
    }
    setCanvasPreviewScrollHold(workspaceCanvasRef.current, false);
  }, []);
  const armPreviewScrollHold = useCallback((restoredTop: number) => {
    lastPreviewRestoredTopRef.current = restoredTop;
    setCanvasPreviewScrollHold(workspaceCanvasRef.current, true);
    if (previewScrollHoldTimerRef.current !== null) {
      window.clearTimeout(previewScrollHoldTimerRef.current);
    }
    previewScrollHoldTimerRef.current = window.setTimeout(() => {
      previewScrollHoldTimerRef.current = null;
      setCanvasPreviewScrollHold(workspaceCanvasRef.current, false);
    }, PREVIEW_SCROLL_HOLD_MS);
  }, []);
  useEffect(() => () => {
    if (previewScrollHoldTimerRef.current !== null) {
      window.clearTimeout(previewScrollHoldTimerRef.current);
    }
  }, []);
  useLayoutEffect(() => {
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return undefined;
    return installBrowseScrollWriteSpy(canvas);
  }, [library]);
  // A viewport restore waiting to be applied in the same commit the new
  // content paints in. Set when a navigation targets a saved offset; the
  // layout effect below positions the canvas before the browser paints, which
  // removes the "first frame at the top, second frame jumps" flicker when
  // switching folders or tabs (UX principle 0005: reduce flashing).
  const pendingViewportRestoreRef = useRef<WorkspaceNavViewport | null>(null);
  useLayoutEffect(() => {
    const viewport = pendingViewportRestoreRef.current;
    if (!viewport) return;
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return;
    const extent = Math.max(0, canvas.scrollHeight - canvas.clientHeight);
    if (extent <= 0) return;
    const targetTop = resolveWorkspaceScrollTop(viewport, extent);
    const previewActive =
      Boolean(previewAsset) ||
      previewRestoring ||
      Boolean(previewAssetRef.current) ||
      previewRestoringRef.current ||
      canvasHasPreviewScrollHold(canvas) ||
      Boolean(canvas.parentElement?.classList.contains("is-viewing"));
    const action = pendingWorkspaceViewportAction({
      previewActive,
      navigationPending: workspaceNavigationPending,
      restoreLoopActive: Boolean(cancelWorkspaceViewportRestoreRef.current),
      intendedTop: viewport.scrollTop,
      targetTop,
      currentTop: canvas.scrollTop,
      extent,
    });
    if (action === "clear") {
      pendingViewportRestoreRef.current = null;
      return;
    }
    logBrowseScrollWrite("pendingViewportRestore", canvas, {
      targetTop,
      intendedTop: viewport.scrollTop,
      currentTop: Math.round(canvas.scrollTop),
      navigationPending: workspaceNavigationPending,
    });
    canvas.scrollTop = targetTop;
  });
  const reportedVisibleWindowKeyRef = useRef("");
  const viewportReportCadenceRef = useRef({
    libraryId: "", intervalMs: VIEWPORT_REPORT_INTERVAL_MS, lastPublishedAt: -Infinity,
  });
  const visibleWindowAssetIdsRef = useRef<ReadonlySet<string>>(new Set());
  const replayDeferredThumbnailPatchesRef = useRef<(() => void) | null>(null);
  const viewportScrollTopRef = useRef<number | undefined>(undefined);
  const viewportGenerationRef = useRef(0);
  const interactionGenerationRef = useRef(0);
  // Serpent-wgl2: the marquee box div is always mounted and moved directly
  // through this ref — never through React state (per-frame state re-renders
  // the whole non-memoized grid).
  const marqueeBoxRef = useRef<HTMLDivElement>(null);
  const previewFocusReturnRef = useRef<string | null>(null);
  // REQ-VIEW-008: snapshot of the browse scroll position + the previewed
  // card's on-screen anchor, captured when the viewer opens so the close
  // path can correct for any reflow that happened while viewing (e.g. the
  // inspector panel toggled and changed the grid's available width).
  const previewScrollSnapshotRef = useRef<BrowseViewSnapshot | null>(null);
  const closingPreviewRef = useRef<string | null>(null);
  // Incremented whenever a viewer open/close supersedes a pending close. This
  // prevents a stale rAF/API completion from clearing the restoring state or
  // focusing the previous card after a rapid reopen of the same asset.
  const previewCloseGenerationRef = useRef(0);
  const previewRestoreFrameRef = useRef<number | null>(null);
  const cancelPreviewViewRestoreRef = useRef<(() => void) | null>(null);

  const beginUserCanvasReflow = useCallback(() => {
    const allowed = interruptPreviewReturnForReflow({
      canvas: workspaceCanvasRef.current,
      viewerOpen: previewAssetRef.current !== null,
      restoring: previewRestoringRef.current,
      generationRef: previewCloseGenerationRef,
      cancelRestoreRef: cancelPreviewViewRestoreRef,
      focusFrameRef: previewRestoreFrameRef,
      closingAssetRef: closingPreviewRef,
      clearHold: clearPreviewScrollHold,
      onInterrupted: () => flushSync(() => {
        previewRestoringRef.current = false;
        setPreviewRestoring(false);
        setPreviewCanvasReady(false);
      }),
    });
    if (!allowed) return false;
    cancelWorkspaceViewportRestoreRef.current?.();
    cancelWorkspaceViewportRestoreRef.current = null;
    pendingViewportRestoreRef.current = null;
    return true;
  }, [clearPreviewScrollHold]);

  // REQ-CANVAS-019: rAF handle for the card-size-slider anchor restore.
  const cardSizeRestoreFrameRef = useRef<number | null>(null);
  // REQ-CANVAS-019: rAF handle for the container-width (sidebar/window
  // resize) anchor restore; separate from the card-size one above so the
  // two triggers never cancel each other's in-flight restoration.
  const reflowRestoreFrameRef = useRef<number | null>(null);
  const cardResizeAnchorRef = useRef<CanvasAnchor | null>(null);
  const cardResizeScrollSnapshotRef = useRef<ScrollOffsetSnapshot | null>(null);
  const reflowAnchorRef = useRef<CanvasAnchor | null>(null);
  const reflowScrollSnapshotRef = useRef<ScrollOffsetSnapshot | null>(null);
  const panelResizeLockRef = useRef(false);
  const panelReflowFrozenWidthRef = useRef<number | null>(null);
  const panelWidthSnapshotRef = useRef({ nav: navPanelWidth, inspector: inspectorPanelWidth });
  const panelResizingRef = useRef(panelResizing);
  useLayoutEffect(() => {
    panelResizingRef.current = panelResizing;
  }, [panelResizing]);

  const capturePanelResizeAnchor = useCallback((lock = true) => {
    if (!beginUserCanvasReflow()) return;
    cancelScheduledAnchorRestore(cardSizeRestoreFrameRef, { notify: true });
    cancelScheduledAnchorRestore(reflowRestoreFrameRef, { notify: true });
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return;
    canvas.classList.remove("is-reflow-restoring");
    const cards: AnchorCard[] = Array.from(
      canvas.querySelectorAll<HTMLElement>("[data-asset-id]"),
    ).map((el) => ({
      assetId: el.dataset.assetId!,
      ...rectLikeFromDomRect(el.getBoundingClientRect()),
    }));
    reflowAnchorRef.current = captureReflowAnchorFromCards(
      cards,
      rectLikeFromDomRect(canvas.getBoundingClientRect()),
    );
    reflowScrollSnapshotRef.current = {
      left: canvas.scrollLeft,
      top: canvas.scrollTop,
    };
    panelReflowFrozenWidthRef.current = canvas.clientWidth;
    canvas.classList.add("is-reflow-frozen");
    canvas.style.setProperty(
      "--reflow-frozen-width",
      `${panelReflowFrozenWidthRef.current}px`,
    );
    panelResizeLockRef.current = lock;
  }, [beginUserCanvasReflow]);

  const restorePanelAfterResize = useCallback(() => {
    panelResizeLockRef.current = false;
    const canvas = workspaceCanvasRef.current;
    const anchor = reflowAnchorRef.current;
    if (!canvas || !anchor) {
      canvas?.classList.remove("is-reflow-restoring");
      return;
    }
    // Keep the child layout observers suspended until the outer anchor has
    // converged. Removing the frozen width is what allows the real reflow;
    // this second class prevents Masonry's legacy raw-scroll loop from
    // racing the anchor compensation during that reflow.
    canvas.classList.remove("is-reflow-frozen");
    canvas.classList.add("is-reflow-restoring");
    scheduleAnchorRestore(
      canvas,
      anchor,
      reflowRestoreFrameRef,
      12,
      () => {
        canvas.classList.remove("is-reflow-restoring");
        reflowAnchorRef.current = null;
        reflowScrollSnapshotRef.current = null;
      },
      reflowScrollSnapshotRef.current ?? undefined,
    );
  }, []);

  useEffect(() => {
    window.addEventListener("pointerup", restorePanelAfterResize);
    return () => window.removeEventListener("pointerup", restorePanelAfterResize);
  }, [restorePanelAfterResize]);

  useLayoutEffect(() => {
    panelResizeReleaseRef.current = restorePanelAfterResize;
    return () => {
      panelResizeReleaseRef.current = () => undefined;
    };
  }, [restorePanelAfterResize]);

  useLayoutEffect(() => {
    if (!panelResizing) {
      panelReflowFrozenWidthRef.current = null;
      const canvas = workspaceCanvasRef.current;
      canvas?.classList.remove("is-reflow-frozen");
      canvas?.style.removeProperty("--reflow-frozen-width");
    }
  }, [panelResizing]);

  useLayoutEffect(() => {
    const previous = panelWidthSnapshotRef.current;
    if (
      previous.nav === navPanelWidth &&
      previous.inspector === inspectorPanelWidth
    ) {
      return;
    }
    panelWidthSnapshotRef.current = {
      nav: navPanelWidth,
      inspector: inspectorPanelWidth,
    };
    if (!reflowAnchorRef.current) return;
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return;
    const snapshot = reflowScrollSnapshotRef.current;
    if (snapshot) {
      canvas.scrollLeft = Math.min(
        Math.max(0, snapshot.left),
        Math.max(0, canvas.scrollWidth - canvas.clientWidth),
      );
      canvas.scrollTop = Math.min(
        Math.max(0, snapshot.top),
        Math.max(0, canvas.scrollHeight - canvas.clientHeight),
      );
    }
    // During a drag, keep the raw offset fixed. Applying anchor deltas on
    // every width tick makes the viewport visibly slide with the divider.
    if (panelResizeLockRef.current) return;
    scheduleAnchorRestore(
      canvas,
      reflowAnchorRef.current,
      reflowRestoreFrameRef,
      10,
      () => {
        if (!panelResizingRef.current) {
          reflowAnchorRef.current = null;
          reflowScrollSnapshotRef.current = null;
        }
      },
      snapshot ?? undefined,
    );
  }, [inspectorPanelWidth, navPanelWidth]);
  useEffect(
    () => () => {
      if (cardSizeRestoreFrameRef.current !== null) {
        cancelScheduledAnchorRestore(cardSizeRestoreFrameRef, { notify: true });
      }
      if (reflowRestoreFrameRef.current !== null) {
        cancelScheduledAnchorRestore(reflowRestoreFrameRef, { notify: true });
      }
      reflowAnchorRef.current = null;
      reflowScrollSnapshotRef.current = null;
    },
    [],
  );
  // 筛选与排序面板：外点 / Esc 自动关闭（现代浮层语义），summary 切换不变。
  const pendingRestoredFocusRef = useRef<string | null>(null);
  const pendingRevealRef = useRef<PendingAssetReveal | null>(null);
  const chooseFolderRef = useRef<
    (
      scope: AssetScope,
      options?: { refreshSidebar?: boolean; blockingNavigation?: boolean },
    ) => Promise<void>
  >(async () => undefined);
  const revealAfterImportRef = useRef<
    (completion: { assets: AssetSummary[] }) => Promise<void>
  >(async () => undefined);
  const offerPostImportSequencesRef = useRef<
    (assets: readonly AssetSummary[]) => void
  >(() => undefined);

  useEffect(
    () => () => {
      cancelPreviewViewRestoreRef.current?.();
      cancelPreviewViewRestoreRef.current = null;
      if (previewRestoreFrameRef.current !== null) {
        window.cancelAnimationFrame(previewRestoreFrameRef.current);
      }
    },
    [],
  );
  // REQ-DND-003: the custom drag ghost node mounted by showAssetDragPreview,
  // kept so onDragEnd can remove it from the document.
  const dragPreviewRef = useRef<HTMLElement | null>(null);
  // HTML5-only drag selection snapshot for internal targets. Native OS drags
  // are resolved from their returned File handles instead; retaining a native
  // drag's ids here would leak a completed session into a later external drop.
  const managedAssetDragIdsRef = useRef<readonly string[] | null>(null);
  const getManagedAssetDragIds = useCallback(
    () =>
      managedAssetDragIdsRef.current
        ? [...managedAssetDragIdsRef.current]
        : null,
    [],
  );
  // Serpent-374266: the same snapshot for managed-folder drags started from the
  // browse canvas. The sidebar needs it to tell whether a folder drop target
  // would change anything; the HTML5 payload itself cannot be read during
  // dragover (protected mode).
  const managedFolderDragIdsRef = useRef<readonly string[] | null>(null);
  const getManagedFolderDragIds = useCallback(
    () =>
      managedFolderDragIdsRef.current
        ? [...managedFolderDragIdsRef.current]
        : null,
    [],
  );
  useEffect(() => {
    const clearManagedFolderDragIds = () => {
      managedFolderDragIdsRef.current = null;
    };
    window.addEventListener("dragend", clearManagedFolderDragIds);
    window.addEventListener("drop", clearManagedFolderDragIds);
    return () => {
      window.removeEventListener("dragend", clearManagedFolderDragIds);
      window.removeEventListener("drop", clearManagedFolderDragIds);
    };
  }, []);
  useEscapeLayer(true, "inline-capture", () => {
    if (
      !managedAssetDragIdsRef.current &&
      !dragPreviewRef.current &&
      draggedMemberId === null
    ) {
      return false;
    }
    setDraggedMemberId(null);
    managedAssetDragIdsRef.current = null;
    dismissAssetDragPreview(dragPreviewRef.current);
    dragPreviewRef.current = null;
  });
  const [pluginUiDialogOpen, setPluginUiDialogOpen] = useState(false);
  const [thumbnailFailures, setThumbnailFailures] = useState<
    Map<string, string>
  >(new Map());
  const [mediaJobsOpen, setMediaJobsOpen] = useState(false);
  const mediaJobsOpenRef = useRef(false);
  const loadMediaJobsRef = useRef<(quiet?: boolean) => Promise<void>>(async () => undefined);
  const [mediaJobs, setMediaJobs] = useState<MediaJobStatus | null>(null);
  const [aiJobs, setAiJobs] = useState<AiJobStatus | null>(null);
  const [pluginJobs, setPluginJobs] = useState<PluginJobStatus | null>(null);
  const [hiddenPluginJobActivityId, setHiddenPluginJobActivityId] = useState<string | null>(null);
  const [mediaJobsLoading, setMediaJobsLoading] = useState(false);
  const [semanticSearchPrefs, setSemanticSearchPrefs] = useState(() => loadSemanticSearchPreferences());
  const [embeddingIndex, setEmbeddingIndex] = useState<EmbeddingIndexSnapshot>({
    phase: "unavailable",
    done: 0,
    total: 0,
    failedCount: 0,
  });
  const [embeddingBinding, setEmbeddingBinding] = useState<{ selectionId: string | null; enabled: boolean; inherit: boolean } | null>(null);
  const [embeddingForLibraryId, setEmbeddingForLibraryId] = useState<string | null>(null);
  const [embeddingInstall, setEmbeddingInstall] = useState<{
    runtimeInstalled: boolean;
    runtimeDownloadable: boolean;
    models: Array<{ modelId: SemanticSearchModelId; installed: boolean }>;
  } | null>(null);
  const [embeddingServices, setEmbeddingServices] = useState<EmbeddingHttpServiceSummary[]>([]);
  const [embeddingInstalling, setEmbeddingInstalling] = useState(false);
  const embeddingRestartRef = useRef(true);
  const lastStartedSelectionRef = useRef<string | null>(null);
  const embeddingSelectionRef = useRef<string | null>(null);
  useEffect(() => subscribeSemanticSearchPreferences(() => {
    setSemanticSearchPrefs(loadSemanticSearchPreferences());
  }), []);
  useEffect(() => subscribeEmbeddingInstallActivity(setEmbeddingInstalling), []);
  const openLibraryId = library?.libraryId ?? null;
  useEffect(() => {
    if (!api || !openLibraryId) return;
    let cancelled = false;
    const load = async () => {
      const [binding, status, services] = await Promise.all([
        api.embeddingGetBinding({ libraryId: openLibraryId }),
        api.embeddingInstallStatus(),
        api.embeddingListServices(),
      ]);
      if (cancelled) return;
      if (binding.ok) setEmbeddingBinding(binding.value);
      if (status.ok) setEmbeddingInstall(status.value);
      if (services.ok && services.value) setEmbeddingServices(services.value);
      setEmbeddingForLibraryId(openLibraryId);
      const prefs = loadSemanticSearchPreferences();
      const libraryBinding = binding.ok
        ? (binding.value.inherit ? undefined : { selectionId: binding.value.selectionId, enabled: binding.value.enabled })
        : undefined;
      const selectionId = resolveEffectiveEmbeddingSelection({
        globalEnabled: prefs.enabled,
        defaultModelId: prefs.modelId,
        libraryBinding,
      });
      const service = services.ok && services.value
        ? services.value.find((item) => item.id === selectionId) ?? null
        : null;
      const ready = semanticToolbarReady({
        selectionId,
        runtimeInstalled: status.ok ? status.value.runtimeInstalled : false,
        models: status.ok ? status.value.models : [],
        service,
      });
      const bound = Boolean(selectionId) && (
        service
          ? service.textStatus === "verified" && service.dimensions != null
          : ready
      );
      if (!bound) setFindSimilarSource(null);
    };
    void load();
    const unsubscribe = subscribeEmbeddingCatalog(() => { void load(); });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [api, openLibraryId]);
  const activeEmbeddingBinding = embeddingForLibraryId === openLibraryId ? embeddingBinding : null;
  const embeddingSelectionId = resolveEffectiveEmbeddingSelection({
    globalEnabled: semanticSearchPrefs.enabled,
    defaultModelId: semanticSearchPrefs.modelId,
    libraryBinding: activeEmbeddingBinding == null || activeEmbeddingBinding.inherit
      ? undefined
      : { selectionId: activeEmbeddingBinding.selectionId, enabled: activeEmbeddingBinding.enabled },
  });
  const embeddingService = embeddingServices.find((service) => service.id === embeddingSelectionId) ?? null;
  const embeddingSearchReady = semanticToolbarReady({
    selectionId: embeddingSelectionId,
    runtimeInstalled: embeddingInstall?.runtimeInstalled ?? false,
    models: embeddingInstall?.models ?? [],
    service: embeddingService,
  });
  const embeddingBound = Boolean(embeddingSelectionId) && (
    embeddingService
      ? embeddingService.textStatus === "verified" && embeddingService.dimensions != null
      : embeddingSearchReady
  );
  embeddingSelectionRef.current = embeddingSearchReady ? embeddingSelectionId : null;
  useEffect(() => {
    embeddingRestartRef.current = true;
  }, [embeddingSelectionId, library?.libraryId]);
  useEffect(() => {
    if (!api || !library) return;
    if (!embeddingSearchReady || !embeddingSelectionId) {
      const previous = lastStartedSelectionRef.current;
      lastStartedSelectionRef.current = null;
      if (!previous) return;
      void api.embeddingIndexStatus({
        libraryId: library.libraryId,
        modelId: previous,
        run: false,
        restart: false,
      }).then((result) => {
        if (result.ok) setEmbeddingIndex(result.value);
      });
      return;
    }
    lastStartedSelectionRef.current = embeddingSelectionId;
    let cancelled = false;
    const tick = () => {
      const restart = embeddingRestartRef.current;
      embeddingRestartRef.current = false;
      void api.embeddingIndexStatus({
        libraryId: library.libraryId,
        modelId: embeddingSelectionId,
        run: true,
        restart,
      }).then((result) => {
        if (cancelled || !result.ok) return;
        setEmbeddingIndex(result.value);
      });
    };
    tick();
    const timer = window.setInterval(
      tick,
      embeddingIndex.phase === "ready" || embeddingIndex.phase === "failed" || embeddingIndex.phase === "unavailable"
        ? 5_000
        : 1_500,
    );
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    api,
    library,
    embeddingSearchReady,
    embeddingSelectionId,
    embeddingIndex.phase,
  ]);
  const semanticSearchActive = embeddingSearchReady && semanticSearchPrefs.searchMode === "semantic";
  const pluginJobsActive = hasActivePluginJobs(pluginJobs);
  const pluginJobActivityCandidate = selectPluginJobActivity(pluginJobs);
  const pluginJobActivity =
    pluginJobActivityCandidate?.jobId === hiddenPluginJobActivityId
      ? null
      : pluginJobActivityCandidate;
  const backgroundJobsActive = useMemo(() => {
    if (aiAnalyzing) return true;
    const mediaActive =
      (mediaJobs?.queued ?? 0) + (mediaJobs?.running ?? 0) > 0;
    const aiActive = (aiJobs?.queued ?? 0) + (aiJobs?.running ?? 0) > 0;
    return mediaActive || aiActive || pluginJobsActive || semanticBackgroundWorkActive({
      installing: embeddingInstalling,
      enabled: embeddingSearchReady,
      phase: embeddingIndex.phase,
    });
  }, [aiAnalyzing, aiJobs, embeddingIndex.phase, embeddingInstalling, embeddingSearchReady, mediaJobs, pluginJobsActive]);
  const openMediaJobs = useCallback(() => {
    setMediaJobsLoading(true);
    setMediaJobsOpen(true);
    void loadMediaJobsRef.current(true);
  }, []);
  const hidePluginJobActivity = useCallback((jobId: string) => {
    setHiddenPluginJobActivityId(jobId);
  }, []);
  const controlAiJobsRef = useRef<
    (action: "pause" | "resume" | "cancel" | "retry", jobIds?: string[]) => Promise<void>
  >(async () => undefined);
  /** Serpent-e97c00: bounded fallback status polling for the open library. */
  const jobStatusCoordinatorRef = useRef<JobStatusCoordinator | null>(null);
  const {
    gate: aiConnectionFailureGate,
    notifyBatchStarted: notifyAiConnectionBatchStarted,
    onRetry: onAiConnectionFailureRetry,
    onAbort: onAiConnectionFailureAbort,
  } = useAiConnectionFailure({
    api: api ?? null,
    libraryId: library?.libraryId,
    failedCount: aiJobs?.failed ?? 0,
    queuedCount: aiJobs?.queued ?? 0,
    runningCount: aiJobs?.running ?? 0,
    aiAnalyzing,
    controlAiJobs: useCallback(
      async (action, jobIds) => {
        await controlAiJobsRef.current(action, jobIds);
      },
      [],
    ),
  });
  const handleAiConnectionFailureRetry = useCallback(async () => {
    const retryJobIds = aiConnectionFailureGate.failedJobIds.filter((jobId) =>
      lastAiBatchJobIdsRef.current.includes(jobId),
    );
    // Wait for Worker retry to persist `queued` before re-arming. Otherwise a
    // status refresh can observe the old terminal `failed` state and finish
    // the retried batch immediately.
    await onAiConnectionFailureRetry();
    if (retryJobIds.length === 0) return;
    aiBatchStatusRequestRef.current++;
    aiBatchJobIdsRef.current = retryJobIds;
    aiBatchSkippedCountRef.current = 0;
    aiBatchKnownJobsRef.current = [];
    aiBatchCounterBaselineRef.current = {
      succeeded: aiJobs?.succeeded ?? 0,
      failed: aiJobs?.failed ?? 0,
    };
    analyzingAssetIdRef.current = lastAiBatchAssetIdRef.current;
    analyzingBatchSizeRef.current = retryJobIds.length;
    setAiBatchProgress(computeAiBatchProgressForJobs(retryJobIds, []));
    flushSync(() => {
      aiAnalyzingRef.current = true;
      setAiAnalyzing(true);
      setAiProgressBannerVisible(true);
    });
    // Progress events drive the banner; a status RPC would wait behind the queue.
  }, [
    aiConnectionFailureGate.failedJobIds,
    aiJobs?.failed,
    aiJobs?.succeeded,
    onAiConnectionFailureRetry,
  ]);


  const selectedFolderId =
    assetScope === "all" || assetScope === "root" ? undefined : assetScope;
  const selectedFolder = folders.find(
    (folder) => folder.folderId === selectedFolderId,
  );
  const selectedAssetFromList = showTrash
    ? trashedAssets.find((a) => a.assetId === selectedAssetId)
    : assets.find((asset) => asset.assetId === selectedAssetId);
  const selectedLayoutEntry = selectedAssetId
    ? browseLayout.find((entry) => entry.assetId === selectedAssetId)
      ?? (virtualBrowseLayout
        ? virtualLayoutEntryForAsset(virtualBrowseLayout, selectedAssetId)
        : undefined)
    : undefined;
  const selectedAssetBase = selectedAssetFromList
    ?? (selectedLayoutEntry ? assetSummaryFromLayoutEntry(selectedLayoutEntry) : undefined);
  const selectedLayoutThumbId =
    selectedAssetBase
      ? ((library?.libraryId && layoutThumbnailArtifacts.libraryId === library.libraryId
          ? layoutThumbnailArtifacts.ids.get(selectedAssetBase.assetId)
          : undefined)
        ?? (selectedAssetBase.thumbnailStatus !== "failed"
          ? selectedLayoutEntry?.previewArtifactId ?? undefined
          : undefined))
      : undefined;
  const selectedAsset = useMemo(
    () =>
      selectedAssetBase
      && selectedLayoutThumbId
      && (!selectedAssetBase.thumbnailArtifactId || selectedAssetBase.thumbnailStatus !== "ready")
        ? {
            ...selectedAssetBase,
            thumbnailStatus: "ready" as const,
            thumbnailArtifactId: selectedLayoutThumbId,
          }
        : selectedAssetBase,
    [selectedAssetBase, selectedLayoutThumbId],
  );

  const {
    handleMetadataDescriptionInput,
    handleMetadataDescriptionSave,
    handleRatingClick,
    handleFavoriteToggle,
    handleSourceUrlInput,
    handleSourceUrlSave,
    handleAuthorInput,
    handleAuthorSave,
    handleOpenSourceUrl,
  } = useInspectorFieldHandlers({
    api: api ?? null,
    shellApi,
    library,
    selectedAsset,
    selectedAssetId,
    selectedAssetIds,
    assetMetadata,
    multiEdit,
    editDescription,
    editFavorite,
    editSourceUrl,
    editAuthor,
    descriptionIsAi,
    aiContent,
    setEditDescription,
    setEditRating,
    setEditFavorite,
    setEditSourceUrl,
    setEditAuthor,
    setDescriptionIsAi,
    setAiContent,
    saveMetadata,
    saveMetadataForSelection,
    batchSetRatingForSelection,
    loadMetadata,
    setNotice,
    setError,
  });

  const displayedPalette = assetMetadata?.effectivePalette ?? [];
  const automaticPaletteRatios = new Map(
    (assetMetadata?.automaticPalette ?? []).map((color) => [
      color.hex,
      color.ratio,
    ]),
  );

  const browseSelectionScopeKey = JSON.stringify([
    library?.libraryId ?? null,
    workspaceTabsState.activeTabId,
    assetScope,
    folderRecursive,
    showTrash,
    trashBrowseTombstoneId,
    showTagManagement,
    activePluginSidebarViewId,
    activeTagId,
    activeCollectionId,
    collectionRecursive,
    activeSmartCollectionId,
    searchValue.trim(),
    findSimilarSource?.assetId ?? null,
  ]);
  const browseSelectionScopeKeyRef = useRef(browseSelectionScopeKey);
  browseSelectionScopeKeyRef.current = browseSelectionScopeKey;
  const canvasTypeaheadPrefixRef = useRef("");
  const [browseInteractionSession, setBrowseInteractionSession] = useState<{
    scopeKey: string;
    selectionHistory: BrowseSelectionHistoryState;
    canvasTypeahead: CanvasTypeaheadState;
  }>(() => ({
    scopeKey: browseSelectionScopeKey,
    selectionHistory: EMPTY_BROWSE_SELECTION_HISTORY,
    canvasTypeahead: EMPTY_CANVAS_TYPEAHEAD,
  }));
  if (browseInteractionSession.scopeKey !== browseSelectionScopeKey) {
    setBrowseInteractionSession({
      scopeKey: browseSelectionScopeKey,
      selectionHistory: EMPTY_BROWSE_SELECTION_HISTORY,
      canvasTypeahead: EMPTY_CANVAS_TYPEAHEAD,
    });
  }
  const browseSelectionHistory =
    browseInteractionSession.scopeKey === browseSelectionScopeKey
      ? browseInteractionSession.selectionHistory
      : EMPTY_BROWSE_SELECTION_HISTORY;
  const canvasTypeahead =
    browseInteractionSession.scopeKey === browseSelectionScopeKey
      ? browseInteractionSession.canvasTypeahead
      : EMPTY_CANVAS_TYPEAHEAD;
  const previousVisibleAssetsRef = useRef<{
    scopeKey: string;
    assets: AssetSummary[];
  }>({ scopeKey: browseSelectionScopeKey, assets: [] });
  const visibleAssets = useMemo(() => {
    const base = showTrash
      ? filterTrashedAssetsAtTombstone(
          trashedAssets,
          trashedFolders,
          trashBrowseTombstoneId,
        )
      : assets;
    const latest = shuffleBrowseItems(base, shuffleSeed, !showTrash);
    const previous = previousVisibleAssetsRef.current;
    return freezeSelectedAssets({
      previous: previous.scopeKey === browseSelectionScopeKey ? previous.assets : [],
      latest,
      selectedAssetIds,
    });
  }, [
    assets,
    selectedAssetIds,
    showTrash,
    shuffleSeed,
    trashBrowseTombstoneId,
    trashedAssets,
    trashedFolders,
    browseSelectionScopeKey,
  ]);
  useLayoutEffect(() => {
    previousVisibleAssetsRef.current = {
      scopeKey: browseSelectionScopeKey,
      assets: visibleAssets,
    };
  }, [browseSelectionScopeKey, visibleAssets]);
  useEffect(() => {
    canvasTypeaheadRequestRef.current += 1;
    canvasTypeaheadPrefixRef.current = "";
    return () => {
      if (canvasTypeaheadTimerRef.current !== undefined) {
        window.clearTimeout(canvasTypeaheadTimerRef.current);
        canvasTypeaheadTimerRef.current = undefined;
      }
    };
  }, [browseSelectionScopeKey]);
  const workspaceTabPresentations = workspaceTabsState.tabs.map((tab) => {
    const effectiveLocation: WorkspaceNavLocation =
      tab.id === workspaceTabsState.activeTabId &&
      library !== null &&
      tab.location.kind !== "similar"
        ? previewAsset
          ? { kind: "preview", assetId: previewAsset.assetId }
          : showPluginSidebarView && activePluginSidebarViewId
            ? { kind: "plugin-sidebar", viewId: activePluginSidebarViewId }
            : showTagManagement
              ? { kind: "tag-management" }
              : showTrash
                ? { kind: "trash", tombstoneId: trashBrowseTombstoneId }
                : activeTagId
                  ? { kind: "tag", tagId: activeTagId }
                  : activeCollectionId
                    ? {
                        kind: "collection",
                        collectionId: activeCollectionId,
                        recursive: collectionRecursive,
                      }
                    : activeSmartCollectionId
                      ? { kind: "smart-collection", collectionId: activeSmartCollectionId }
                      : assetScope === "all"
                        ? { kind: "all" }
                        : assetScope === "root"
                          ? { kind: "root" }
                          : { kind: "folder", folderId: assetScope }
        : tab.location;

    const presented = presentWorkspaceTab(
      effectiveLocation === tab.location ? tab : { ...tab, location: effectiveLocation },
      {
        folders,
        linkedFolders,
        collections,
        smartCollections,
        tags,
        assets: previewAsset ? [previewAsset, ...visibleAssets, ...assets] : [...visibleAssets, ...assets],
        pluginViews: pluginSidebarViews,
        locale,
        t,
      },
    );

    const isDirtyTab = dirtyPluginViews.some((entry) => {
      if (effectiveLocation.kind === "preview") {
        if (entry.assetId && entry.assetId === effectiveLocation.assetId) return true;
        if (
          tab.id === workspaceTabsState.activeTabId &&
          matchedFormatViewerForPreview &&
          entry.contributionId === matchedFormatViewerForPreview.id &&
          !entry.assetId
        ) {
          return true;
        }
        return false;
      }
      if (effectiveLocation.kind === "plugin-sidebar") {
        return entry.contributionId === effectiveLocation.viewId;
      }
      return false;
    });

    return isDirtyTab
      ? {
          ...presented,
          title: `${presented.title} *`,
          tip: `${presented.tip} *`,
        }
      : presented;
  });

  // Serpent-b963a9: masonry/justified canvases use the full-scope layout index
  // for geometry, so shuffling only the loaded summaries leaves the cards in
  // the original order whenever a filter is active. Keep the API rank index
  // unchanged for pagination, but use the same client shuffle for rendering.
  const visibleBrowseLayout = useMemo(() => {
    return shuffleBrowseItems(browseLayout, shuffleSeed, !showTrash);
  }, [browseLayout, showTrash, shuffleSeed]);
  const shuffleOrder = useMemo(() => {
    if (shuffleSeed === null || showTrash) return null;
    const total = virtualBrowseLayout?.total ?? 0;
    if (total <= 0) return null;
    return shuffledIndexOrder(total, shuffleSeed);
  }, [shuffleSeed, showTrash, virtualBrowseLayout?.total]);
  const visibleVirtualBrowseLayout = useMemo(() => {
    if (!virtualBrowseLayout) return null;
    if (!shuffleOrder) return virtualBrowseLayout;
    return permuteVirtualBrowseLayout(virtualBrowseLayout, shuffleOrder);
  }, [shuffleOrder, virtualBrowseLayout]);

  // Report mounted cards and real layout slots. A fresh scrollbar destination
  // can queue its thumbnail work before the page summaries mount, while the
  // compact-layout scroll listener below fetches those summaries in parallel.
  useEffect(() => {
    if (!api || !library) return;
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return;
    // A new browse layout can follow an asset mutation while the visible IDs
    // stay identical. Reset the renderer-side guard so it can re-arm the
    // Worker after the Worker invalidates its corresponding key.
    reportedVisibleWindowKeyRef.current = "";
    interactionGenerationRef.current += 1;
    viewportScrollTopRef.current = undefined;
    const report = () => {
      const intersectingIds = collectIntersectingCanvasAssetIds(
        canvas,
        (assetId) => isGeometryPlaceholder({ assetId }),
      );
      const orderedIds = orderedIdsForViewportPriorityReport({
        visibleIds: intersectingIds,
        ...(visibleVirtualBrowseLayout
          ? {
              virtualLayout: {
                indexOf: (assetId) => visibleVirtualBrowseLayout.indexByAssetId.get(assetId),
                idAt: (index) => {
                  const published = virtualLayoutPublishedId(visibleVirtualBrowseLayout, index);
                  return isGeometryPlaceholder({ assetId: published }) ? undefined : published;
                },
                total: visibleVirtualBrowseLayout.total,
              },
            }
          : {}),
        fallbackOrderedIds: visibleBrowseLayout.map((entry) => entry.assetId),
      });
      const bands = composeBrowseViewportPriorityBands({
        intersectingIds,
        focusedIds: [
          previewAssetRef.current?.assetId,
          selectedAssetIdRef.current,
        ],
        orderedIds,
        loadedIds: assetsRef.current.map((asset) => asset.assetId),
        scrollTop: canvas.scrollTop,
        previousScrollTop: viewportScrollTopRef.current,
        viewportHeight: canvas.clientHeight,
      });
      if (!bands) return;
      viewportScrollTopRef.current = canvas.scrollTop;
      const key = viewportPriorityReportKey(library.libraryId, bands, 0);
      if (key === reportedVisibleWindowKeyRef.current) return;
      reportedVisibleWindowKeyRef.current = key;
      viewportGenerationRef.current += 1;
      visibleWindowAssetIdsRef.current = new Set(bands.visible);
      if ((window as RendererWindow).serpent?.e2e) {
        window.dispatchEvent(new CustomEvent("serpent:e2e-visible-window", { detail: bands }));
      }
      void api.reportVisibleWindow({
        libraryId: library.libraryId,
        assetIds: bands.visible,
        consumerId: `browse:${window.name || "main"}`,
        interactionGeneration: interactionGenerationRef.current,
        viewportGeneration: viewportGenerationRef.current,
        direction: bands.direction,
        focusedAssetIds: bands.focused,
        nearForwardAssetIds: bands.nearForward,
        nearBackwardAssetIds: bands.nearBackward,
        scopeWarmAssetIds: bands.scopeWarm,
      });
    };
    // A trailing timer is restarted by summary/dimension reflows, delaying the
    // very work that fills this viewport. Publish on a fixed frame cadence;
    // keep its deadline across reflows and bound reports during a long scroll.
    if (viewportReportCadenceRef.current.libraryId !== library.libraryId) {
      viewportReportCadenceRef.current = {
        libraryId: library.libraryId,
        intervalMs: VIEWPORT_REPORT_INTERVAL_MS,
        lastPublishedAt: -Infinity,
      };
    }
    const reportOwner = { libraryId: library.libraryId, generation: libraryViewSessionRef.current.generation };
    const reporting = createCoalescedFrame(report, window, viewportReportCadenceRef.current, () =>
      libraryRef.current?.libraryId === reportOwner.libraryId
        && isCurrentLibraryViewSession(libraryViewSessionRef.current, reportOwner));
    const schedule = () => reporting.request();
    canvas.addEventListener("scroll", schedule, { passive: true });
    canvas.addEventListener(CANVAS_LAYOUT_COMMITTED_EVENT, schedule);
    schedule();
    return () => {
      canvas.removeEventListener("scroll", schedule);
      canvas.removeEventListener(CANVAS_LAYOUT_COMMITTED_EVENT, schedule);
      reporting.cancel();
    };
  }, [api, library, assetViewMode, visibleBrowseLayout, visibleVirtualBrowseLayout]);

  // Map the scrollbar to the compact real-asset index. One-frame coalescing
  // avoids request spam without spending 50ms of the 500ms loading budget.
  useEffect(() => {
    if (!api || !library) return;
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return;
    const rankById = virtualBrowseLayout
      ? virtualBrowseLayout.indexByAssetId
      : new Map(
          browseLayout.map((entry, index) => [entry.assetId, index] as const),
        );
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        const total = virtualBrowseLayout?.total ?? browseLayout.length;
        if (total === 0) return;
        const canvasRect = canvas.getBoundingClientRect();
        const visibleRanks: number[] = [];
        for (const grid of canvas.querySelectorAll<HTMLElement>(
          ".masonry-columns, .justified-rows",
        )) {
          const layout = readPublishedCanvasAssetLayout(grid);
          const layoutIndex = readPublishedCanvasAssetLayoutIndex(grid);
          const gridRect = grid.getBoundingClientRect();
          if (layout) {
            const gridContentTop = gridRect.top - canvasRect.top + canvas.scrollTop;
            const viewTop = canvas.scrollTop - gridContentTop;
            const viewBottom = viewTop + canvas.clientHeight;
            for (const item of layout) {
              if (item.y + item.height < viewTop || item.y > viewBottom) continue;
              const rank = browseRankFromPublishedId(item.id, rankById);
              if (rank !== undefined && rank >= 0 && rank < total) {
                visibleRanks.push(rank);
              }
            }
          } else if (layoutIndex && layoutIndex.total > 0) {
            const gridContentTop = gridRect.top - canvasRect.top + canvas.scrollTop;
            const viewTop = canvas.scrollTop - gridContentTop;
            const viewBottom = viewTop + canvas.clientHeight;
            layoutIndex.forEachIntersecting(
              {
                left: 0,
                top: viewTop,
                right: Math.max(1, gridRect.width),
                bottom: viewBottom,
              },
              (item) => {
                const rank = browseRankFromPublishedId(item.id, rankById);
                if (rank !== undefined && rank >= 0 && rank < total) {
                  visibleRanks.push(rank);
                }
              },
            );
          } else {
            for (const slot of grid.querySelectorAll<HTMLElement>("[data-layout-index]")) {
              const rect = slot.getBoundingClientRect();
              if (
                rect.bottom <= canvasRect.top
                || rect.top >= canvasRect.bottom
                || rect.right <= canvasRect.left
                || rect.left >= canvasRect.right
              ) continue;
              const rank = Number(slot.dataset.layoutIndex);
              if (Number.isSafeInteger(rank) && rank >= 0 && rank < total) {
                visibleRanks.push(rank);
              }
            }
          }
        }
        if (visibleRanks.length > 0) {
          if (shuffleOrder) {
            void ensureBrowseVisibleIndices(visibleRanks);
          } else {
            void ensureBrowseVisibleRange(
              Math.min(...visibleRanks),
              Math.max(...visibleRanks),
            );
          }
          return;
        }
        const maxScroll = Math.max(0, canvas.scrollHeight - canvas.clientHeight);
        const ratio = maxScroll <= 0 ? 0 : canvas.scrollTop / maxScroll;
        const displayCenter = Math.round(ratio * Math.max(0, total - 1));
        const sourceCenter = shuffleOrder?.[displayCenter] ?? displayCenter;
        // Neighbor pages are added by browsePageOffsetsForRange. Passing a
        // ±page-size span here would queue 3–4 windows behind a jump.
        if (shuffleOrder) {
          void ensureBrowseVisibleIndices([sourceCenter]);
        } else {
          void ensureBrowseVisibleRange(sourceCenter, sourceCenter);
        }
      });
    };
    canvas.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      canvas.removeEventListener("scroll", schedule);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [
    api,
    browseLayout,
    ensureBrowseVisibleRange,
    ensureBrowseVisibleIndices,
    library,
    shuffleOrder,
    virtualBrowseLayout,
  ]);

  const pluginBrowseScope = useMemo<Partial<PluginContributionContext["browse"]>>(
    () => buildPluginBrowseScope({
      selectedFolderId,
      showTrash,
      collectionId: activeCollectionId ?? activeSmartCollectionId,
      tagId: activeTagId,
      searchValue,
      filter: {
        colorFilter,
        excludeColorFilter,
        formatFilter,
        excludeFormatFilter,
        tagFilter,
        excludeTagFilter,
        excludedTagFilter,
        tagFilterMatch,
        ratingFilter,
        excludeRatingFilter,
        favoriteFilter,
        sourceUrlFilter,
        availabilityFilter,
        excludeAvailabilityFilter,
        widthRange,
        heightRange,
        aspectRatioRange,
        aspectRatioRanges,
        longEdgeRange,
        durationRange,
        dateFilter,
      },
    }),
    [
      activeCollectionId,
      activeSmartCollectionId,
      activeTagId,
      aspectRatioRange,
      aspectRatioRanges,
      availabilityFilter,
      colorFilter,
      dateFilter,
      durationRange,
      excludeAvailabilityFilter,
      excludeColorFilter,
      excludeFormatFilter,
      excludeRatingFilter,
      excludeTagFilter,
      excludedTagFilter,
      favoriteFilter,
      formatFilter,
      heightRange,
      ratingFilter,
      searchValue,
      selectedFolderId,
      showTrash,
      sourceUrlFilter,
      tagFilter,
      tagFilterMatch,
      widthRange,
      longEdgeRange,
    ],
  );
  const pluginViewerState = useMemo<Partial<PluginContributionContext["viewer"]>>(
    () => buildPluginViewerState(previewAsset, Boolean(document.fullscreenElement)),
    [previewAsset],
  );
  const pluginSurfaceContext = useMemo(() => createPluginMenuContributionContext({
    descriptor: { type: "workspace", assetIds: [...selectedAssetIds] },
    assets: visibleAssets,
    libraryId: library?.libraryId,
    busy,
    locale,
    browse: pluginBrowseScope,
    viewer: pluginViewerState,
  }), [busy, library?.libraryId, locale, pluginBrowseScope, pluginViewerState, selectedAssetIds, visibleAssets]);
  const desktopFiltersAndSort = useMemo(
    () =>
      buildActiveDesktopFiltersAndSort({
        searchValue,
        formatFilter,
        excludeFormatFilter,
        colorFilter,
        excludeColorFilter,
        colorSimilarity,
        activeTagId,
        tags,
        tagFilter,
        tagFilterExpression,
        tagFilterMode,
        tagFilterLastValidExpression,
        excludeTagFilter,
        excludedTagFilter,
        includeAiTagFilter,
        tagFilterMatch,
        ratingFilter,
        excludeRatingFilter,
        includeAiRatingFilter,
        favoriteFilter,
        sourceUrlFilter,
        availabilityFilter,
        excludeAvailabilityFilter,
        widthRange,
        heightRange,
        aspectRatioRange,
        aspectRatioRanges,
        longEdgeRange,
        durationRange,
        dateFilter,
        sortField,
        sortOrder,
        searchSortField,
        searchSortOrder,
      }),
    [
      searchValue,
      formatFilter,
      excludeFormatFilter,
      colorFilter,
      excludeColorFilter,
      colorSimilarity,
      activeTagId,
      tags,
      tagFilter,
      tagFilterExpression,
      tagFilterMode,
      tagFilterLastValidExpression,
      excludeTagFilter,
      excludedTagFilter,
      includeAiTagFilter,
      tagFilterMatch,
      ratingFilter,
      excludeRatingFilter,
      includeAiRatingFilter,
      favoriteFilter,
      sourceUrlFilter,
      availabilityFilter,
      excludeAvailabilityFilter,
      widthRange,
      heightRange,
      aspectRatioRange,
      aspectRatioRanges,
      longEdgeRange,
      durationRange,
      dateFilter,
      sortField,
      sortOrder,
      searchSortField,
      searchSortOrder,
    ],
  );
  const desktopTabsInput = useMemo<DesktopWorkspaceTabInput[]>(
    () =>
      workspaceTabsState.tabs.map((tab, index) => {
        const isActive = tab.id === workspaceTabsState.activeTabId;
        const effectiveLocation: WorkspaceNavLocation =
          isActive && library !== null && tab.location.kind !== "similar"
            ? previewAsset
              ? { kind: "preview", assetId: previewAsset.assetId }
              : showPluginSidebarView && activePluginSidebarViewId
                ? { kind: "plugin-sidebar", viewId: activePluginSidebarViewId }
                : showTagManagement
                  ? { kind: "tag-management" }
                  : showTrash
                    ? { kind: "trash", tombstoneId: trashBrowseTombstoneId }
                    : activeTagId
                      ? { kind: "tag", tagId: activeTagId }
                      : activeCollectionId
                        ? {
                            kind: "collection",
                            collectionId: activeCollectionId,
                            recursive: collectionRecursive,
                          }
                        : activeSmartCollectionId
                          ? { kind: "smart-collection", collectionId: activeSmartCollectionId }
                          : assetScope === "all"
                            ? { kind: "all" }
                            : assetScope === "root"
                              ? { kind: "root" }
                              : { kind: "folder", folderId: assetScope }
            : tab.location;
        return {
          id: tab.id,
          title: workspaceTabPresentations[index]?.title ?? tab.id,
          pinned: false,
          active: isActive,
          location: effectiveLocation,
        };
      }),
    [
      workspaceTabsState.tabs,
      workspaceTabsState.activeTabId,
      workspaceTabPresentations,
      library,
      previewAsset,
      showPluginSidebarView,
      activePluginSidebarViewId,
      showTagManagement,
      showTrash,
      trashBrowseTombstoneId,
      activeTagId,
      activeCollectionId,
      collectionRecursive,
      activeSmartCollectionId,
      assetScope,
    ],
  );
  const desktopUserState = useMemo(
    () =>
      buildDesktopUserState({
        library,
        assetScope,
        folders,
        linkedFolders,
        collections,
        smartCollections,
        activeCollectionId,
        activeSmartCollectionId,
        folderRecursive,
        collectionRecursive,
        searchValue,
        showIgnoredItems,
        showTrash,
        showTagManagement,
        showPluginSidebarView,
        selectedAssetIds,
        visibleAssets,
        selectedFolderIds,
        previewAsset,
        tabs: desktopTabsInput,
        filters: desktopFiltersAndSort.filters,
        sort: desktopFiltersAndSort.sort,
        layout: {
          mode: assetViewMode,
          cardSize: assetCardSize,
          showSubfolders: activeCollectionId !== null ? collectionRecursive : folderRecursive,
        },
      }),
    [
      library,
      assetScope,
      folders,
      linkedFolders,
      collections,
      smartCollections,
      activeCollectionId,
      activeSmartCollectionId,
      folderRecursive,
      collectionRecursive,
      searchValue,
      showIgnoredItems,
      showTrash,
      showTagManagement,
      showPluginSidebarView,
      selectedAssetIds,
      visibleAssets,
      selectedFolderIds,
      previewAsset,
      desktopTabsInput,
      desktopFiltersAndSort,
      assetViewMode,
      assetCardSize,
    ],
  );
  useEffect(() => {
    shellApi?.syncDesktopState?.(desktopUserState);
  }, [shellApi, desktopUserState]);

  // Serpent-6pcd: assets at the current trash hop only (no source-folder grouping).
  const assetRenderSections = useMemo(
    () => [{ key: "", label: null as string | null, assets: visibleAssets }],
    [visibleAssets],
  );
  // CU-U1: origin chip context for recursive folder / mixed-folder surfaces.
  const sourceBadgeContext = useMemo(() => {
    const mixedFolderBrowse =
      Boolean(searchValue.trim()) ||
      Boolean(activeTagId) ||
      Boolean(activeCollectionId) ||
      Boolean(activeSmartCollectionId);
    return {
      assetScope,
      mixedFolderBrowse,
    };
  }, [
    assetScope,
    searchValue,
    activeTagId,
    activeCollectionId,
    activeSmartCollectionId,
  ]);

  const organizationBrowseScope = activeSmartCollectionId
    ? ("smart-collection" as const)
    : activeCollectionId
      ? ("collection" as const)
      : ("folder" as const);
  const importMenuCopy = resolveImportMenuCopy(organizationBrowseScope);

  const browseEmptyState = useMemo(() => {
    const discoverySnapshot = {
      colorFilter,
      excludeColorFilter,
      formatFilter,
      excludeFormatFilter,
      tagFilter,
      tagFilterExpression,
      tagFilterMode,
      excludeTagFilter,
      excludedTagFilter,
      includeAiTagFilter,
      ratingFilter,
      excludeRatingFilter,
      includeAiRatingFilter,
      favoriteFilter,
      sourceUrlFilter,
      availabilityFilter,
      excludeAvailabilityFilter,
      widthRange,
      heightRange,
      aspectRatioRange,
      aspectRatioRanges,
      longEdgeRange,
      durationRange,
      dateFilter,
    };
    const hasActiveDiscovery =
      searchValue.trim() !== "" ||
      buildActiveFilterChips(discoverySnapshot).length > 0;
    return resolveBrowseEmptyState({
      showTrash,
      hasActiveDiscovery,
      hasSelectedFolder: Boolean(selectedFolder),
      organizationScope: organizationBrowseScope,
    });
  }, [
    showTrash,
    searchValue,
    selectedFolder,
    organizationBrowseScope,
    colorFilter,
    excludeColorFilter,
    formatFilter,
    excludeFormatFilter,
    tagFilter,
    tagFilterExpression,
    tagFilterMode,
    excludeTagFilter,
    excludedTagFilter,
    includeAiTagFilter,
    ratingFilter,
    excludeRatingFilter,
    includeAiRatingFilter,
    favoriteFilter,
    sourceUrlFilter,
    availabilityFilter,
    excludeAvailabilityFilter,
    widthRange,
    heightRange,
    aspectRatioRange,
    aspectRatioRanges,
    longEdgeRange,
    durationRange,
    dateFilter,
  ]);

  // CANVAS-022: folders-only (recursive off, zero direct assets) must not
  // mount an empty asset grid — its min-height:100% left a large void.
  const filteredFolderCounts = useFilteredFolderCounts({
    api,
    libraryId: library?.libraryId,
    filters: currentQueryDefinition({ searchValue: null }).filters,
    showIgnored: showIgnoredItems,
    enabled: !showTrash,
    refreshToken: filteredFolderCountRefreshToken,
  });
  const canvasFolderBrowseEntries = useMemo(() => {
    if (!showTrash) return filteredFolderBrowseEntries(folderBrowseEntries, filteredFolderCounts);
    return trashedFoldersToBrowseEntries(
      filterTrashedFoldersAtTombstone(trashedFolders, trashBrowseTombstoneId),
    );
  }, [folderBrowseEntries, filteredFolderCounts, showTrash, trashBrowseTombstoneId, trashedFolders]);
  const trashBreadcrumbHops = useMemo(
    () =>
      showTrash
        ? buildTrashBreadcrumbHops(
            trashedFolders,
            trashBrowseTombstoneId,
            t("scope.trash"),
          )
        : [],
    [showTrash, t, trashBrowseTombstoneId, trashedFolders],
  );
  const scopeBreadcrumbSegments = buildScopeBreadcrumbSegments(
    {
      showTrash,
      trashBreadcrumbHops,
      activeTagLabel: activeTagId
        ? (resolveTagScope(tags, activeTagId)?.name ?? null)
        : null,
      activeCollectionLabel: activeCollectionId
        ? (collections.find(
            (collection) => collection.collectionId === activeCollectionId,
          )?.name ?? null)
        : null,
      activeSmartCollectionLabel: activeSmartCollectionId
        ? (smartCollections.find(
            (collection) => collection.collectionId === activeSmartCollectionId,
          )?.name ?? null)
        : null,
      assetScope,
      folderTrail:
        assetScope !== "all" && assetScope !== "root"
          ? buildManagedFolderBreadcrumbTrail(folders, assetScope).length > 0
            ? buildManagedFolderBreadcrumbTrail(folders, assetScope)
            : buildLinkedFolderBreadcrumbTrail(linkedFolders, assetScope)
          : [],
      linkedFolderLabel: null,
    },
    t,
  );
  const browseCanvasBodyLayout = resolveBrowseCanvasBodyLayout(
    visibleAssets.length,
    canvasFolderBrowseEntries.length,
  );

  // Serpent-b8a853: the include-subfolders hint pulses only for the folder-scope
  // button (not the collection variant), in a folder browsing mode that shows
  // child-folder cards but zero direct assets, while the recursive toggle is
  // off, the global feature-hint switch is on, and the hint is not yet
  // dismissed (the user has never expanded this folder's subfolders). The
  // pulse is a pure derived state, so it keeps breathing while the condition
  // holds and stops the moment the user enables recursive for the folder.
  const recursiveHintActive =
    recursiveHintKey !== null &&
    assetScope !== "all" &&
    assetScope !== "root" &&
    !showTrash &&
    !showTagManagement &&
    !showPluginSidebarView &&
    !activeTagId &&
    !activeCollectionId &&
    !activeSmartCollectionId &&
    shouldFlashRecursiveSubfoldersHint({
      recursiveEnabled: folderRecursive,
      hintsEnabled: isFeatureHintEnabled(featureHintPrefs),
      alreadyDismissed: hasFeatureHintBeenShown(
        featureHintPrefs,
        recursiveHintKey,
      ),
      hasChildFoldersWithoutDirectAssets:
        browseCanvasBodyLayout.mode === "folders-only",
    });

  const visibleAssetById = useMemo(() => {
    const map = new Map<string, (typeof visibleAssets)[number]>();
    for (const asset of visibleAssets) {
      map.set(asset.assetId, asset);
    }
    return map;
  }, [visibleAssets]);

  const {
    hoverViews: pluginHoverViews,
    previewProviders: pluginPreviewProviders,
  } = usePluginHoverPreviews(
    pluginManagerApi,
    library?.libraryId,
    Boolean(library),
    pluginContributionRefreshKey,
  );

  const isBuiltinHoverPreviewable = useCallback(
    (assetId: string) => {
      const asset = visibleAssetById.get(assetId);
      return asset ? isCardHoverPreviewable(asset) : false;
    },
    [visibleAssetById],
  );

  const resolvePluginHoverView = useCallback(
    (assetId: string) => {
      const asset = visibleAssetById.get(assetId);
      if (!asset || pluginHoverViews.length === 0) return undefined;
      return findHoverPreviewViewForAsset(
        pluginHoverViews,
        asset,
        pluginSurfaceContext,
      );
    },
    [pluginHoverViews, pluginSurfaceContext, visibleAssetById],
  );

  const hasPluginPreviewProvider = useCallback(
    (assetId: string) => {
      const asset = visibleAssetById.get(assetId);
      if (!asset || pluginPreviewProviders.length === 0) return false;
      return hasPreviewProviderForAsset(pluginPreviewProviders, asset);
    },
    [pluginPreviewProviders, visibleAssetById],
  );

  const isHoverPreviewable = useCallback(
    (assetId: string) => {
      if (isBuiltinHoverPreviewable(assetId)) return true;
      return resolvePluginHoverView(assetId) !== undefined || hasPluginPreviewProvider(assetId);
    },
    [hasPluginPreviewProvider, isBuiltinHoverPreviewable, resolvePluginHoverView],
  );

  const {
    hoveredAssetId,
    setHoveredAssetId,
    clearHoveredAssetId,
    activePreviewAssetId,
    activeResolution,
    activePluginHoverView,
    retryLiveVideoProxyFallback,
  } = useAssetCardHoverPreview({
    api,
    pluginApi: pluginManagerApi,
    libraryId: library?.libraryId,
    primarySelectedAssetId: selectedAssetId,
    isPreviewable: isHoverPreviewable,
    isBuiltinPreviewable: isBuiltinHoverPreviewable,
    resolvePluginHoverView,
    hasPluginPreviewProvider,
    pluginRefreshKey: pluginContributionRefreshKey,
  });
  const hoveredAssetIdRef = useRef<string | null>(null);
  hoveredAssetIdRef.current = hoveredAssetId;

  const fetchOrderedSelection = useCallback(async () => {
    const ids = await fetchBrowseScopeAssetIds();
    return ids && shuffleSeed !== null && !showTrash ? shuffleBrowseItems(ids, shuffleSeed) : ids;
  }, [fetchBrowseScopeAssetIds, shuffleSeed, showTrash]);
  const partialSelection = !showTrash &&
    (virtualBrowseLayout?.total ?? searchTotal ?? 0) > visibleAssets.length;

  const selectionAssetIds = useMemo(() => {
    if (assetViewMode !== "masonry") return undefined;
    return computeMasonrySelectionAssetIds(
      visibleAssets,
      masonryGridWidth,
      assetCardSize,
      canvasPrefs.fields.name ||
        canvasPrefs.fields.size ||
        canvasPrefs.fields.date,
    );
  }, [
    assetCardSize,
    assetViewMode,
    canvasPrefs.fields.date,
    canvasPrefs.fields.name,
    canvasPrefs.fields.size,
    masonryGridWidth,
    visibleAssets,
  ]);

  useLayoutEffect(() => {
    if (assetViewMode !== "masonry") return;
    const element = assetGridRef.current;
    if (!element) return;
    const tracks = element.querySelector<HTMLElement>(".masonry-columns") ?? element;
    const updateWidth = () => setMasonryGridWidth(tracks === element ? elementContentBoxWidthPx(element) : tracks.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(tracks);
    return () => observer.disconnect();
  }, [assetViewMode, visibleAssets.length, canvasFolderBrowseEntries.length, showTagManagement, showTrash]);

  // REQ-FOLDER-010 / Serpent-nu6o: selection order must match the canvas,
  // including trash tombstone cards (folderBrowseEntries is empty in trash).
  const visibleFolderIds = useMemo(
    () => canvasFolderBrowseEntries.map((entry) => entry.folderId),
    [canvasFolderBrowseEntries],
  );
  const marqueeLayoutKey = useMemo(
    () =>
      buildMarqueeLayoutKey({
        viewMode: assetViewMode,
        cardSize: assetCardSize,
        masonryGridWidth,
        fields: canvasPrefs.fields,
        assetIds:
          selectionAssetIds ?? visibleAssets.map((asset) => asset.assetId),
        folderIds: visibleFolderIds,
      }),
    [
      assetCardSize,
      assetViewMode,
      canvasPrefs.fields,
      masonryGridWidth,
      selectionAssetIds,
      visibleAssets,
      visibleFolderIds,
    ],
  );
  const recordSelectionChange = useCallback(
    (before: readonly string[], after: readonly string[]) => {
      const next = recordBrowseSelectionChange(
        browseSelectionHistory,
        before,
        after,
        operationHistory?.undoTop?.historyEntryId ?? null,
      );
      selectedAssetIdsRef.current = [...after];
      setBrowseInteractionSession((current) =>
        current.scopeKey === browseSelectionScopeKey
          ? { ...current, selectionHistory: next }
          : current,
      );
    },
    [browseSelectionHistory, browseSelectionScopeKey, operationHistory?.undoTop?.historyEntryId],
  );
  const {
    handleCanvasMouseDown,
    clearAssetSelection,
    selectionAnchorRef,
    setAssetSelectionAnchor,
    handleCardClick,
    handleFolderCardClick,
    cardMouseDownRef,
    selectedIdSet,
  } = useAssetSelection({
    assets: visibleAssets,
    selectedAssetIds,
    setSelectedAssetIds,
    onSelectionChange: recordSelectionChange,
    setSelectedAssetId,
    previewAsset,
    draggedMemberId,
    draggedCollectionId,
    workspaceCanvasRef,
    marqueeBoxRef,
    folderIds: visibleFolderIds,
    selectionAssetIds,
    masonryShiftSelection: assetViewMode === "masonry",
    fetchShiftAssetIds: virtualBrowseLayout ? async () => {
      const ids = await fetchBrowseScopeAssetIds();
      if (!ids || ids.length !== virtualBrowseLayout.total) return null;
      return shuffleOrder ? shuffleOrder.map((index) => ids[index]!) : ids;
    } : undefined,
    shiftSelectionScopeKey: JSON.stringify([browseSelectionScopeKey, assetViewMode, shuffleSeed, sortField, sortOrder, searchSortField, searchSortOrder, visibleFolderIds]),
    marqueeLayoutKey,
    selectedFolderIds,
    setSelectedFolderIds,
    onSelectionCleared: () => {
      setHoveredAssetId(null);
      // An import reveal intentionally re-applies selection once its first
      // content refresh settles. A deliberate blank-canvas click must cancel
      // that pending action, otherwise a just-imported sequence is impossible
      // to deselect for the next 280 ms.
      pendingRevealRef.current = null;
      pendingRestoredFocusRef.current = null;
    },
  });
  const selectedFolderIdSet = useMemo(
    () => new Set(selectedFolderIds),
    [selectedFolderIds],
  );
  const folderInspectorCards = useMemo(
    () => selectedAssetIds.length > 0
      ? []
      : folderBrowseEntries.filter((entry) => selectedFolderIdSet.has(entry.folderId)),
    [selectedAssetIds.length, folderBrowseEntries, selectedFolderIdSet],
  );
  const currentFolderInspectorRef = useMemo(() => {
    if (selectedAssetIds.length > 0 || folderInspectorCards.length > 0 || !library) return null;
    const parentId = resolveFolderBrowseParentId({
      assetScope,
      showTrash,
      activeTagId,
      activeCollectionId,
      activeSmartCollectionId,
      folders,
      linkedFolders,
      searchActive: searchValue.trim() !== "",
    });
    if (typeof parentId !== "string") return null;
    const managed = folders.some((folder) => folder.folderId === parentId);
    return {
      locationKind: managed ? "managed" as const : "linked" as const,
      folderId: parentId,
    };
  }, [
    selectedAssetIds.length,
    folderInspectorCards.length,
    library,
    assetScope,
    showTrash,
    activeTagId,
    activeCollectionId,
    activeSmartCollectionId,
    folders,
    linkedFolders,
    searchValue,
  ]);
  const currentFolderInspectorRefreshKey = currentFolderInspectorRef?.locationKind === "linked"
    ? linkedFolders.map((folder) => `${folder.folderId}:${folder.status}`).join("|")
    : "";
  const folderInspector = useFolderInspector({
    api,
    libraryId: library?.libraryId ?? null,
    enabled: folderInspectorCards.length > 0 || currentFolderInspectorRef !== null,
    cardEntries: folderInspectorCards,
    currentRef: currentFolderInspectorRef,
    refreshKey: currentFolderInspectorRefreshKey,
  });
  const folderInspectorAppearance = folderInspector?.entries.length === 1
    ? folders.find((folder) => folder.folderId === folderInspector.entries[0]?.folderId)?.appearance
      ?? linkedFolders.find((folder) => folder.folderId === folderInspector.entries[0]?.folderId)?.appearance
      ?? null
    : null;

  const browseScopeAssetIds = useMemo(() => {
    const rows = showTrash ? trashedAssets : assets;
    return rows.map((asset) => asset.assetId);
  }, [showTrash, trashedAssets, assets]);
  const workspaceBrowseCount = useMemo(() => {
    if (showTagManagement) return tags.length;
    if (searchTotal !== null) return searchTotal;
    return showTrash ? trashedAssets.length : visibleAssets.length;
  }, [
    showTagManagement,
    tags.length,
    searchTotal,
    showTrash,
    trashedAssets.length,
    visibleAssets.length,
  ]);
  // Serpent-ws4k: select-all / invert cover the *whole* browse scope, not just
  // the loaded page, so they resolve the full id set on demand (idsOnly).
  // A stale id set (scope switched mid-fetch) and a null/empty resolve are
  // both no-ops — matching the pre-pagination synchronous guards, they never
  // clear an existing selection.
  const selectAllBrowseScope = useCallback(async () => {
    const previous = selectedAssetIdsRef.current;
    const ids = await fetchBrowseScopeAssetIds();
    if (previous !== selectedAssetIdsRef.current) return;
    if (!ids || ids.length === 0) return;
    recordSelectionChange(selectedAssetIdsRef.current, ids);
    setSelectedAssetIds([...ids]);
    setSelectedAssetId(ids.at(-1));
    setAssetSelectionAnchor(ids[0] ?? null);
  }, [
    fetchBrowseScopeAssetIds,
    recordSelectionChange,
    setAssetSelectionAnchor,
    setSelectedAssetId,
    setSelectedAssetIds,
  ]);

  const invertBrowseScope = useCallback(async () => {
    const ids = await fetchBrowseScopeAssetIds();
    if (!ids || ids.length === 0) return;
    const before = selectedAssetIdsRef.current;
    const next = invertSelection(ids, before);
    recordSelectionChange(before, next);
    setSelectedAssetIds(next);
    setSelectedAssetId(next.at(-1));
    setAssetSelectionAnchor(next[0] ?? null);
  }, [
    fetchBrowseScopeAssetIds,
    recordSelectionChange,
    setAssetSelectionAnchor,
    setSelectedAssetId,
    setSelectedAssetIds,
  ]);

  const handleCanvasTypeaheadKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        !library ||
        previewAsset ||
        showTrash ||
        showTagManagement ||
        showPluginSidebarView ||
        document.body.classList.contains("serpent-modal-open") ||
        isImeKeyboardEvent(event.nativeEvent) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const focusedCard = target.closest<HTMLElement>(".asset-card");
      if (!focusedCard || !event.currentTarget.contains(focusedCard)) return;

      const result = advanceCanvasTypeaheadInput(
        canvasTypeahead,
        event.key,
        Date.now(),
        locale,
      );
      if (!result.handled) return;
      event.preventDefault();
      const requestId = ++canvasTypeaheadRequestRef.current;
      const scopeKey = browseSelectionScopeKey;
      canvasTypeaheadPrefixRef.current = result.state.prefix;
      if (event.key === "Escape") {
        event.stopPropagation();
        if (canvasTypeaheadTimerRef.current !== undefined) {
          window.clearTimeout(canvasTypeaheadTimerRef.current);
          canvasTypeaheadTimerRef.current = undefined;
        }
      } else {
        if (canvasTypeaheadTimerRef.current !== undefined) {
          window.clearTimeout(canvasTypeaheadTimerRef.current);
        }
        canvasTypeaheadTimerRef.current = window.setTimeout(() => {
          canvasTypeaheadTimerRef.current = undefined;
          canvasTypeaheadRequestRef.current += 1;
          canvasTypeaheadPrefixRef.current = "";
          setBrowseInteractionSession((current) =>
            current.scopeKey === browseSelectionScopeKey
              ? { ...current, canvasTypeahead: EMPTY_CANVAS_TYPEAHEAD }
              : current,
          );
        }, 1_000);
      }
      setBrowseInteractionSession((current) =>
        current.scopeKey === browseSelectionScopeKey
          ? { ...current, canvasTypeahead: result.state }
          : current,
      );
      if (event.key === "Escape") return;
      void searchBrowseFilenamePrefix(result.state.prefix).then(async (assetIds) => {
        if (
          requestId !== canvasTypeaheadRequestRef.current ||
          scopeKey !== browseSelectionScopeKeyRef.current ||
          result.state.prefix !== canvasTypeaheadPrefixRef.current
        ) return;
        const matches = assetIds ?? [];
        const matchIndex = matches.length > 0
          ? result.state.matchIndex % matches.length
          : 0;
        const targetAssetId = matches[matchIndex] ?? null;
        const resolvedState = {
          ...result.state,
          matchIndex,
          matchCount: matches.length,
          matchedAssetId: targetAssetId,
        };
        setBrowseInteractionSession((current) =>
          current.scopeKey === scopeKey && current.canvasTypeahead.prefix === result.state.prefix
            ? { ...current, canvasTypeahead: resolvedState }
            : current,
        );
        if (!targetAssetId) return;
        await focusCanvasTypeaheadAsset({
          canvas: workspaceCanvasRef.current,
          assetId: targetAssetId,
          fetchScopeAssetIds: fetchBrowseScopeAssetIds,
          ensureVisibleIndices: ensureBrowseVisibleIndices,
          shouldContinue: () =>
            requestId === canvasTypeaheadRequestRef.current &&
            scopeKey === browseSelectionScopeKeyRef.current,
        });
      });
    },
    [
      library,
      locale,
      previewAsset,
      searchBrowseFilenamePrefix,
      fetchBrowseScopeAssetIds,
      ensureBrowseVisibleIndices,
      workspaceCanvasRef,
      showPluginSidebarView,
      showTagManagement,
      showTrash,
      browseSelectionScopeKey,
      canvasTypeahead,
    ],
  );

  useSelectionKeyboard({
    enabled: Boolean(library),
    platform: SHORTCUT_PLATFORM,
    previewOpen: Boolean(previewAsset),
    browseScopeAssetIds,
    selectedAssetIds,
    clearAssetSelection,
    onSelectAll: () => void selectAllBrowseScope(),
    onInvert: () => void invertBrowseScope(),
  });

  useEffect(() => {
    if (!shellApi) return;
    return shellApi.onInvertSelection(() => {
      if (previewAsset) return;
      if (editableTextFocused) return;
      if (
        document.activeElement instanceof HTMLIFrameElement ||
        activePluginSidebarViewIdRef.current !== null ||
        previewUsesFormatViewerRef.current
      ) {
        return;
      }
      if (hasActiveModalDialog()) return;
      if (browseScopeAssetIds.length === 0) return;
      void invertBrowseScope();
    });
  }, [
    shellApi,
    previewAsset,
    editableTextFocused,
    browseScopeAssetIds,
    invertBrowseScope,
    setAssetSelectionAnchor,
  ]);

  useEffect(() => {
    if (!shellApi) return;
    return shellApi.onShellNotify((payload) => {
      if (payload.mode === 'dialog') {
        const title = payload.title?.trim()
          || (payload.severity === 'warning'
            ? t('dialog.blockingError.automationWarning')
            : payload.severity === 'info'
              ? t('dialog.blockingError.automationNotice')
              : t('dialog.blockingError.automationError'));
        showBlockingError(title, payload.message);
        return;
      }
      if (payload.severity === 'error') setError(payload.message);
      else if (payload.severity === 'warning') setWarning(payload.message);
      else setNotice(payload.message);
    });
  }, [shellApi, setError, setWarning, setNotice, showBlockingError, t]);

  useEffect(() => {
    const notify = () => setWarning(t("nav.quickSaveFailed"));
    window.addEventListener(quickSaveFailed, notify);
    return () => window.removeEventListener(quickSaveFailed, notify);
  }, [setWarning, t]);

  useEffect(() => {
    if (!shellApi) return;
    return shellApi.onCommandCompleted((payload) => {
      // Serpent-fmbr: MCP operations show the same toasts as manual ones —
      // composed here from the structured result, never MCP-specific wording.
      const toast = automationCommandToast(payload, locale);
      if (toast !== undefined) setNotice(toast.message, toast.historyEntryId);
    });
  }, [shellApi, locale, setNotice]);

  // REQ-FOLDER-001/002/003/010: load direct child folder cards whenever the
  // browse parent is a managed folder or the managed root; cleared for
  // trash/tag/collection/smart-collection/search/linked-only views.
  useEffect(() => {
    let cancelled = false;
    async function loadFolderBrowseEntries() {
      const viewSession = library
        ? ensureLibraryView(library.libraryId)
        : null;
      const parentFolderId =
        api && library
          ? resolveFolderBrowseParentId({
              assetScope,
              showTrash,
              activeTagId,
              activeCollectionId,
              activeSmartCollectionId,
              folders,
              linkedFolders,
              searchActive: Boolean(searchValue.trim()),
            })
          : undefined;
      if (!api || !library || parentFolderId === undefined) {
        if (!cancelled) setFolderBrowseEntries([]);
        return;
      }
      // Recursive browse still shows direct child folder cards unless the
      // Settings switch turns that off (Serpent-4e9caa).
      if (
        !shouldShowFolderBrowseCards(
          assetScope,
          folderRecursive,
          showFolderCardsWhenRecursive,
        )
      ) {
        if (!cancelled) setFolderBrowseEntries([]);
        return;
      }
      if (!viewSession) return;
      const read = folderMutationProjectionGateRef.current.issueRead(viewSession);
      const result = await api.listFolderBrowseEntries({
        libraryId: library.libraryId,
        parentFolderId,
        showIgnored: showIgnoredItems,
      });
      if (
        !cancelled &&
        isCurrentLibraryView(viewSession) &&
        folderMutationProjectionGateRef.current.mayApply(read, viewSession) &&
        result.ok
      ) {
        setFolderBrowseEntries(result.value);
      }
    }
    void loadFolderBrowseEntries();
    return () => {
      cancelled = true;
    };
  }, [
    api,
    library,
    assetScope,
    showTrash,
    activeTagId,
    activeCollectionId,
    activeSmartCollectionId,
    folders,
    linkedFolders,
    searchValue,
    showIgnoredItems,
    folderRecursive,
    showFolderCardsWhenRecursive,
    ensureLibraryView,
    isCurrentLibraryView,
    // Serpent-d0nv: a cover candidate's thumbnail.ready bumps this token so
    // the row re-fetches and the generated cover appears without navigation.
    folderBrowseRefreshToken,
  ]);

  // Serpent-d0nv: keep the cover-candidate asset set (from the last browse
  // entries response) visible to the thumbnail event subscriber so a ready
  // cover refreshes the folder-card row without a full reload.
  useEffect(() => {
    folderNavigationCoversRef.current = folderNavigationCovers;
  }, [folderNavigationCovers]);

  useEffect(() => {
    folderCoverCandidateAssetIdsRef.current = collectFolderCoverCandidateAssetIds(
      folderBrowseEntries,
      folderNavigationCovers,
    );
  }, [folderBrowseEntries, folderNavigationCovers]);

  const previewIndex = previewAsset
    ? visibleAssets.findIndex((asset) => asset.assetId === previewAsset.assetId)
    : -1;
  const selectedAssets = useMemo(
    () => visibleAssets.filter((asset) => selectedIdSet.has(asset.assetId)),
    [selectedIdSet, visibleAssets],
  );
  const diskDeleteKeyboardTargets = useMemo(() => {
    const menuSkipScope = browseScopeFromVirtualLayout(virtualBrowseLayout);
    const report = buildMultiAssetMenuSkipReport(
      selectedAssetIds,
      visibleAssets,
      selectedFolderIds,
      menuSkipScope,
    );
    const visibleById = new Map(
      visibleAssets.map((asset) => [asset.assetId, asset]),
    );
    return {
      assetIds: report.trash.processAssetIds.filter((assetId) => {
        const asset = visibleById.get(assetId);
        return canDeleteAssetFromDiskWithShortcut(asset);
      }),
      folderIds: [...report.trash.processFolderIds],
    };
  }, [selectedAssetIds, visibleAssets, selectedFolderIds, virtualBrowseLayout]);
  const menuSkipScope = useMemo(
    () => browseScopeFromVirtualLayout(virtualBrowseLayout),
    [virtualBrowseLayout],
  );
  const resizeAssetCards = useCallback(
    (requestedSize: number, clientX?: number, clientY?: number) => {
      const root = workspaceCanvasRef.current;
      const width = root ? browseCardLayoutWidthPx(root) : 0;
      const stops = enumerateDiscreteCardSizes(width);
      const nextSize = nearestDiscreteCardSize(
        Math.min(
          CARD_SIZE_MAX,
          Math.max(CARD_SIZE_MIN, Math.round(requestedSize)),
        ),
        stops,
      );
      if (!root || nextSize === assetCardSize || !beginUserCanvasReflow()) return;

      const rootRect = root.getBoundingClientRect();
      const anchorX = clientX ?? rootRect.left + rootRect.width / 2;
      const anchorY = clientY ?? rootRect.top + rootRect.height / 2;
      const cardEls = Array.from(
        root.querySelectorAll<HTMLElement>("[data-asset-id]"),
      );
      const cards: AnchorCard[] = cardEls.map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          assetId: el.dataset.assetId!,
          ...rectLikeFromDomRect(rect),
        };
      });
      const pointed = document
        .elementFromPoint(anchorX, anchorY)
        ?.closest<HTMLElement>("[data-asset-id]");
      const pointedInRoot = pointed && root.contains(pointed) ? pointed : null;
      const anchorCard = pointedInRoot
        ? cards.find((card) => card.assetId === pointedInRoot.dataset.assetId) ?? null
        : pickNearestCard(cards, rootRect, anchorX, anchorY);
      const anchorState = anchorCard
        ? captureAnchor(anchorCard, anchorX, anchorY)
        : null;
      const previousAnchor = cardResizeAnchorRef.current;
      const previousScroll = cardResizeScrollSnapshotRef.current;
      const pointerMoved = Boolean(
        previousAnchor &&
          anchorState &&
          Math.hypot(
            previousAnchor.clientX - anchorState.clientX,
            previousAnchor.clientY - anchorState.clientY,
          ) > 24,
      );
      const scrollMoved = Boolean(
        previousScroll &&
          Math.abs(previousScroll.top - root.scrollTop) > 1,
      );
      // One continuous pinch keeps the first anchor. A later gesture whose
      // pointer or scroll offset moved (slider, then wheel on another card)
      // has to recapture; otherwise the stale snapshot scrolls back to the
      // start of the previous gesture.
      if (!previousAnchor || pointerMoved || scrollMoved) {
        cardResizeAnchorRef.current = anchorState;
        cardResizeScrollSnapshotRef.current = {
          left: root.scrollLeft,
          top: root.scrollTop,
        };
      }

      // Virtual geometry compensation and the width-reflow anchor must not
      // fight the pointer anchor. Cancel an in-flight width restore so its
      // completion callback cannot clear this zoom anchor.
      if (reflowRestoreFrameRef.current !== null) {
        cancelScheduledAnchorRestore(reflowRestoreFrameRef);
        reflowRestoreFrameRef.current = null;
      }
      reflowAnchorRef.current = null;
      reflowScrollSnapshotRef.current = null;
      if (cardResizeAnchorRef.current) {
        root.classList.add("is-reflow-restoring");
      }
      setCanvasPrefs((p) => ({ ...p, cardSize: nextSize }));
      // Serpent-32p: always re-anchor after settle; width/size reflow may reset
      // scrollTop mid-wait, and bailing left the visible set wrong.
      scheduleAnchorRestore(
        root,
        cardResizeAnchorRef.current,
        cardSizeRestoreFrameRef,
        30,
        () => {
          root.classList.remove("is-reflow-restoring");
          cardResizeAnchorRef.current = null;
          cardResizeScrollSnapshotRef.current = null;
        },
        cardResizeScrollSnapshotRef.current ?? undefined,
      );
    },
    [assetCardSize, beginUserCanvasReflow],
  );

  // REQ-CANVAS-019: dragging the sidebar or resizing the window changes the
  // canvas's available width, which the grid/masonry/justified layouts react
  // to by reflowing (different column/row placement). Left unhandled, that
  // reflow leaves the raw scroll offset pointing at a different area of the
  // grid. Watch the canvas's own box size (not the preview toggle, which
  // moves the host to a full-size overlay while preserving the canvas
  // viewport) and re-anchor scroll the same way the card-size slider does.
  useEffect(() => {
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return;
    let lastWidth: number | null = null;
    const host = canvas.parentElement;
    const observer = new ResizeObserver(() => {
      // The host is the flex item whose width changes when a divider moves.
      // Read the canvas's current width instead of trusting observer entry
      // ordering when both elements resize in the same notification.
      const width = browseCardLayoutWidthPx(canvas);
      const contentWidth = elementContentBoxWidthPx(canvas);
      // The viewer overlay preserves the canvas width. View-restore.ts owns
      // scroll restoration for the viewer close path, so a preview transition
      // must never be interpreted as a reflow.
      if (width <= 0) {
        lastWidth = null;
        setFolderCanvasContentWidthPx(0);
        return;
      }
      setCanvasWidthPx(Math.round(width));
      setFolderCanvasContentWidthPx(Math.round(contentWidth));
      if (lastWidth === null) {
        lastWidth = width;
        return;
      }
      if (
        width === lastWidth ||
        previewAssetRef.current ||
        previewRestoringRef.current ||
        canvasHasPreviewScrollHold(canvas) ||
        // Ctrl-wheel / slider zoom owns the pointer anchor. A scrollbar
        // width change in that window must not retarget scroll to the
        // topmost card and leave the pointed card below the fold.
        cardResizeAnchorRef.current
      ) {
        lastWidth = width;
        return;
      }
      lastWidth = width;

      const rootRect = canvas.getBoundingClientRect();
      const cards: AnchorCard[] = Array.from(
        canvas.querySelectorAll<HTMLElement>("[data-asset-id]"),
      ).map((el) => ({
        assetId: el.dataset.assetId!,
        ...rectLikeFromDomRect(el.getBoundingClientRect()),
      }));
      // Prefer topmost visible card so the leading visible set (A/B/C) stays
      // after column-count changes — center-nearest jumped too easily.
      reflowAnchorRef.current = retainReflowAnchor(
        reflowAnchorRef.current,
        cards,
        rectLikeFromDomRect(rootRect),
      );
      if (!reflowScrollSnapshotRef.current) {
        reflowScrollSnapshotRef.current = {
          left: canvas.scrollLeft,
          top: canvas.scrollTop,
        };
      }
      if (panelResizeLockRef.current) {
        const snapshot = reflowScrollSnapshotRef.current;
        if (snapshot) {
          canvas.scrollLeft = snapshot.left;
          canvas.scrollTop = snapshot.top;
        }
        return;
      }
      scheduleAnchorRestore(
        canvas,
        reflowAnchorRef.current,
        reflowRestoreFrameRef,
        10,
        () => {
          if (!panelResizingRef.current) {
      canvas.classList.remove("is-reflow-restoring");
      reflowAnchorRef.current = null;
      reflowScrollSnapshotRef.current = null;
      cardResizeAnchorRef.current = null;
      cardResizeScrollSnapshotRef.current = null;
          }
        },
        reflowScrollSnapshotRef.current ?? undefined,
      );
    });
    observer.observe(canvas);
    if (host) observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!previewAsset && !previewRestoring) return;
    if (cardSizeRestoreFrameRef.current !== null) {
      cancelScheduledAnchorRestore(cardSizeRestoreFrameRef, { notify: true });
      cardSizeRestoreFrameRef.current = null;
    }
    if (reflowRestoreFrameRef.current !== null) {
      cancelScheduledAnchorRestore(reflowRestoreFrameRef, { notify: true });
      reflowRestoreFrameRef.current = null;
    }
    cardResizeAnchorRef.current = null;
    cardResizeScrollSnapshotRef.current = null;
    reflowAnchorRef.current = null;
    reflowScrollSnapshotRef.current = null;
  }, [previewAsset, previewRestoring]);

  const viewerTextDirty = Boolean(
    previewAsset &&
      viewerTextDirtyEntry?.assetId === previewAsset.assetId &&
      viewerTextDirtyEntry.dirty,
  );
  const viewerExternalStatusBanner =
    previewAsset && viewerExternalBannerEntry?.assetId === previewAsset.assetId
      ? viewerExternalBannerEntry.banner
      : null;
  const handleViewerTextDirtyChange = useCallback(
    (dirty: boolean) => {
      const currentAssetId = previewAssetRef.current?.assetId;
      if (!currentAssetId || !dirty) {
        setViewerTextDirtyEntry(null);
        return;
      }
      setViewerTextDirtyEntry({ assetId: currentAssetId, dirty: true });
    },
    [],
  );
  useEffect(() => {
    if (skipGlobalLayoutPersistenceRef.current) return;
    saveCanvasPreferences(canvasPrefs);
  }, [canvasPrefs]);
  const applyInitialCardSize = useCallback((nextCardSize: number) => {
    if (!Number.isFinite(nextCardSize) || nextCardSize <= 0) return;
    setCanvasPrefs((prev) =>
      prev.cardSize === nextCardSize ? prev : { ...prev, cardSize: nextCardSize },
    );
  }, []);
  useEffect(() => {
    saveBrowseSortPreferences({
      version: 1,
      field: sortField,
      order: sortOrder,
    });
  }, [sortField, sortOrder]);
  useEffect(() => {
    saveSearchSortPreferences({
      version: 1,
      field: searchSortField,
      order: searchSortOrder,
    });
  }, [searchSortField, searchSortOrder]);
  useEffect(() => {
    saveAiUiPreferences(aiUiPrefs);
  }, [aiUiPrefs]);

  useEffect(() => {
    saveImageSequencePreferences(imageSequencePrefs);
  }, [imageSequencePrefs]);
  useEffect(() => {
    saveViewerChromePreferences(viewerChromePrefs);
  }, [viewerChromePrefs]);

  useEffect(() => {
    const canvas = workspaceCanvasRef.current;
    if (!canvas) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || previewAsset) return;
      event.preventDefault();
      const wheelSample = {
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
      };
      // Mouse notches: sign-only (one stop). Trackpad pinch: normalize LINE/PAGE
      // into pixels for the continuous high-gain path (Serpent-fvpi / Serpent-7ny).
      const delta =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? event.deltaY * 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? event.deltaY * canvas.clientHeight
            : event.deltaY;
      const stops = assetViewMode === "masonry" ? masonryStops(browseCardLayoutWidthPx(canvas)) : enumerateDiscreteCardSizes(browseCardLayoutWidthPx(canvas));
      const nextSize = nextDiscreteCardSizeFromWheelDelta(
        assetViewMode === "masonry" ? masonryStopForSize(assetCardSize, stops) : assetCardSize,
        delta,
        stops,
        wheelSample,
      );
      resizeAssetCards(nextSize, event.clientX, event.clientY);
    };
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", handleWheel);
  }, [assetCardSize, assetViewMode, previewAsset, resizeAssetCards]);

  // Browse canvas Cmd/Ctrl+=|-|0 — discrete card stops; 0 = default size
  // (Serpent-46i9 / Serpent-7ny). Viewer owns the chord while preview is open.
  useEffect(() => {
    if (previewAsset) return;
    const applyZoomAction = (action: GlobalZoomAction) => {
      const canvas = workspaceCanvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      const centerX = rect
        ? rect.left + rect.width / 2
        : undefined;
      const centerY = rect
        ? rect.top + rect.height / 2
        : undefined;
      if (action === "reset") {
        resizeAssetCards(defaultKeyboardCardSize(), centerX, centerY);
        return;
      }
      const stops = (assetViewMode === "masonry" ? masonryStops : enumerateDiscreteCardSizes)(canvas ? browseCardLayoutWidthPx(canvas) : 0);
      resizeAssetCards(
        stepDiscreteCardSize(
          assetViewMode === "masonry" ? masonryStopForSize(assetCardSize, stops) : assetCardSize,
          action === "in" ? 1 : -1,
          stops,
        ),
        centerX,
        centerY,
      );
    };
    const onShortcutInput = (shortcutInput: ShortcutEventLike, event: KeyboardEvent | MouseEvent) => {
      if (shouldIgnoreGlobalZoomShortcut(event.target)) return;
      const action = matchGlobalZoomShortcut(shortcutInput, SHORTCUT_PLATFORM);
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      applyZoomAction(action);
    };
    const onMenuZoom = (event: Event) => {
      if (shouldIgnoreGlobalZoomShortcut(document.activeElement)) return;
      const action = (event as CustomEvent<GlobalZoomAction>).detail;
      if (action !== "in" && action !== "out" && action !== "reset") return;
      applyZoomAction(action);
    };
    const removeShortcutInputs = listenForShortcutInputs(document, onShortcutInput);
    window.addEventListener(GLOBAL_ZOOM_MENU_ACTION_EVENT, onMenuZoom);
    return () => {
      removeShortcutInputs();
      window.removeEventListener(GLOBAL_ZOOM_MENU_ACTION_EVENT, onMenuZoom);
    };
  }, [assetCardSize, assetViewMode, previewAsset, resizeAssetCards]);

  const saveCurrentWorkspaceHistoryViewport = useCallback(() => {
    if (workspaceHistoryReplayActiveRef.current) {
      return;
    }
    cancelWorkspaceViewportRestoreRef.current?.();
    cancelWorkspaceViewportRestoreRef.current = null;
    navHistoryRef.current.saveCurrentViewport(
      captureWorkspaceNavViewport(workspaceCanvasRef.current),
    );
    if (navHistoryRef.current.current.kind === "tag-management") {
      navHistoryRef.current.saveCurrentTagManagementState(
        tagManagementViewStateRef.current,
      );
    }
  }, [navHistoryRef]);

  const openAssetPreview = useCallback((
    asset: AssetSummary,
    options?: { recordHistory?: boolean; openedWithEnter?: boolean },
  ) => {
    if (asset.availability !== "available" || asset.deletedAt) return;
    // Opening an asset can spawn a dedicated viewer tab that keeps the current
    // browse tab intact. The new tab's history starts at the current browse
    // scope (inheriting the exact search/filter/sort state and scroll offset,
    // independently of the original tab). When the active tab is not an asset
    // list at all (plugin view or tag management), use the folder that owns
    // the asset as the backing page instead of mirroring those tool pages.
    if (
      options?.recordHistory !== false &&
      canvasPrefs.openAssetInNewTab &&
      navHistoryRef.current.current.kind !== "preview"
    ) {
      const activeLocation = navHistoryRef.current.current;
      const activeIsAssetList = workspaceLocationHostsAssetList(activeLocation);
      const backingLocation = activeIsAssetList
        ? activeLocation
        : assetFolderWorkspaceLocation(asset);
      void addWorkspaceTab({
        locations: [
          backingLocation,
          { kind: "preview", assetId: asset.assetId },
        ],
        inheritActiveContext: activeIsAssetList,
      });
      return;
    }
    previewOpenedWithEnterRef.current = options?.openedWithEnter === true;
    previewAssetRef.current = asset;
    pendingViewportRestoreRef.current = null;
    if (
      options?.recordHistory !== false &&
      navHistoryRef.current.current.kind !== "preview"
    ) {
      saveCurrentWorkspaceHistoryViewport();
    }
    // Serpent-ayf: entering the viewer always shows chrome, regardless of
    // whatever idle state accumulated while browsing; only opening (not
    // navigateAssetPreview) wakes it.
    wakeViewerChrome();
    if (previewRestoreFrameRef.current !== null) {
      window.cancelAnimationFrame(previewRestoreFrameRef.current);
      previewRestoreFrameRef.current = null;
    }
    previewCloseGenerationRef.current += 1;
    closingPreviewRef.current = null;
    previewAssetRef.current = asset;
    previewRestoringRef.current = false;
    pendingViewportRestoreRef.current = null;
    setPreviewRestoring(false);
    setPreviewCanvasReady(false);
    cancelPreviewViewRestoreRef.current?.();
    cancelPreviewViewRestoreRef.current = null;
    clearPreviewScrollHold();
    // A card-size or panel reflow may still have an anchor-restoration frame
    // queued when the user opens the viewer immediately after resizing. That
    // stale callback must not overwrite the viewer-close snapshot later.
    if (cardSizeRestoreFrameRef.current !== null) {
      cancelScheduledAnchorRestore(cardSizeRestoreFrameRef, { notify: true });
      cardSizeRestoreFrameRef.current = null;
    }
    if (reflowRestoreFrameRef.current !== null) {
      cancelScheduledAnchorRestore(reflowRestoreFrameRef, { notify: true });
      reflowRestoreFrameRef.current = null;
    }
    cardResizeAnchorRef.current = null;
    cardResizeScrollSnapshotRef.current = null;
    reflowAnchorRef.current = null;
    reflowScrollSnapshotRef.current = null;
    previewFocusReturnRef.current = asset.assetId;
    const canvas = workspaceCanvasRef.current;
    if (canvas) {
      const card = Array.from(
        canvas.querySelectorAll<HTMLElement>("[data-asset-id]"),
      ).find((el) => el.dataset.assetId === asset.assetId);
      previewScrollSnapshotRef.current = captureBrowseViewSnapshot(
        asset.assetId,
        card?.getBoundingClientRect() ?? null,
        canvas.scrollLeft,
        canvas.scrollTop,
        Math.max(0, canvas.scrollHeight - canvas.clientHeight),
      );
      logBrowseScrollWrite("openAssetPreview.capture", canvas, {
        snapshotTop: Math.round(canvas.scrollTop),
        hasCard: Boolean(card),
      });
    } else {
      previewScrollSnapshotRef.current = null;
    }
    setSelectedAssetIds([asset.assetId]);
    setSelectedAssetId(asset.assetId);
    selectionAnchorRef.current = asset.assetId;
    setPreviewAsset(asset);
    // Serpent-b7e173：打开查看器注册一个历史状态。已是 preview（重复打开）则
    // 原地替换，避免叠层 preview；applyWorkspaceLocation 回放时 suppress 不重复记。
    if (options?.recordHistory !== false) {
      const previewLocation: WorkspaceNavLocation = {
        kind: "preview",
        assetId: asset.assetId,
      };
      if (navHistoryRef.current.current.kind === "preview" && !previewUsesFormatViewerRef.current) {
        navHistoryRef.current.replaceCurrent(previewLocation);
      } else {
        navHistoryRef.current.push(previewLocation);
        workspaceHistoryReplayActiveRef.current = false;
      }
      syncActiveWorkspaceTabLocation();
      setNavHistoryUi({
        canBack: navHistoryRef.current.canBack,
        canForward: navHistoryRef.current.canForward,
      });
    }
  }, [addWorkspaceTab, canvasPrefs.openAssetInNewTab, navHistoryRef, saveCurrentWorkspaceHistoryViewport, selectionAnchorRef, setNavHistoryUi, syncActiveWorkspaceTabLocation, wakeViewerChrome, clearPreviewScrollHold]);

  useEffect(() => {
    if (!shellApi) return;
    return shellApi.onRevealAsset(({ libraryId: targetLibraryId, asset, openViewer }) => {
      if (!library || library.libraryId !== targetLibraryId) return;
      if (openViewer) {
        // Keep active plugin workspace / format viewer in nav history so Back returns cleanly.
        openAssetPreview(asset);
        return;
      }
      const reveal = pendingRevealFromAssets([asset]);
      if (reveal) {
        pendingRevealRef.current = reveal;
      }
      const targetScope = browseScopeForAsset(asset) ?? 'root';
      void chooseFolderRef.current(targetScope);
    });
  }, [shellApi, library, openAssetPreview]);

  const persistAssetColorSpace = useCallback(async (assetId: string, colorSpace: string | null) => {
    if (!api || !library) return;
    const result = await api.setAssetColorSpaceOverride({
      libraryId: library.libraryId,
      assetId,
      colorSpace,
    });
    if (!result.ok) {
      setError(t("toast.colorSpaceSaveFailed"));
      return;
    }
    setNotice(t("toast.colorSpaceSaved"));
  }, [api, library, setError, setNotice, t]);

  const navigateAssetPreview = useCallback((
    asset: AssetSummary,
    options?: { recordHistory?: boolean },
  ) => {
    setSelectedAssetIds([asset.assetId]);
    setSelectedAssetId(asset.assetId);
    selectionAnchorRef.current = asset.assetId;
    previewFocusReturnRef.current = asset.assetId;
    setPreviewAsset(asset);
    // Serpent-b7e173：查看器内切资产只更新当前 preview 条目的 assetId，不新增历史。
    if (options?.recordHistory !== false) {
      navHistoryRef.current.replaceCurrent({
        kind: "preview",
        assetId: asset.assetId,
      });
      syncActiveWorkspaceTabLocation();
      setNavHistoryUi({
        canBack: navHistoryRef.current.canBack,
        canForward: navHistoryRef.current.canForward,
      });
    }
  }, [navHistoryRef, selectionAnchorRef, setNavHistoryUi, syncActiveWorkspaceTabLocation]);

  const mediaPlayback = useMediaPlayback({
    api: api ?? null,
    libraryId: library?.libraryId ?? null,
    current: previewAsset,
    shuffleSeed,
    getOrderedIds: fetchBrowseScopeAssetIds,
    ensureLoaded: (rank) => ensureBrowseVisibleIndices([rank]),
    navigate: navigateAssetPreview,
    setError,
  });

  useEffect(() => {
    const pendingPreview = pendingWorkspacePreviewRef.current;
    if (!pendingPreview) return;
    if (!pendingPreview.isCurrent()) {
      pendingWorkspacePreviewRef.current = null;
      return;
    }
    const target = [...visibleAssets, ...assets].find(
      (asset) => asset.assetId === pendingPreview.assetId,
    );
    if (!target) return;
    const canvas = workspaceCanvasRef.current;
    if (canvas) {
      const extent = Math.max(0, canvas.scrollHeight - canvas.clientHeight);
      canvas.scrollTo({
        top: resolveWorkspaceScrollTop(pendingPreview.viewport, extent),
        left: 0,
      });
    }
    pendingWorkspacePreviewRef.current = null;
    openAssetPreview(target, { recordHistory: false });
  }, [assets, openAssetPreview, visibleAssets]);

  const closeAssetPreview = useCallback(async (
    restoreBrowsePosition = true,
    updateHistory = true,
  ) => {
    // A scope transition can arrive after React has already cleared
    // `previewAsset` but before browse restoration finishes. Cancel that
    // stale restoration even when there is no longer an asset to close,
    // otherwise the previous scope can scroll/focus the newly selected scope.
    if (!restoreBrowsePosition) {
      cancelPreviewViewRestoreRef.current?.();
      cancelPreviewViewRestoreRef.current = null;
      if (previewRestoreFrameRef.current !== null) {
        window.cancelAnimationFrame(previewRestoreFrameRef.current);
        previewRestoreFrameRef.current = null;
      }
    }
    const closingAsset = previewAsset;
    if (!closingAsset) return;
    if (closingPreviewRef.current === closingAsset.assetId) return;
    previewOpenedWithEnterRef.current = false;
    // Serpent-b7e173：查看器被关闭时（无论 X/Esc 显式关还是导航触发），若当前
    // 历史条目仍是 preview 则硬移除——否则「从预览导航到别处」会残留一个已关闭
    // 的 preview，导致 back 回到它。back()/forward() 已移 index（当前非 preview）
    // 或导航 push 会截断，不在此重复处理。
    if (updateHistory && navHistoryRef.current.current.kind === "preview") {
      navHistoryRef.current.dismissCurrent();
      syncActiveWorkspaceTabLocation();
      setNavHistoryUi({
        canBack: navHistoryRef.current.canBack,
        canForward: navHistoryRef.current.canForward,
      });
    }
    const closeGeneration = ++previewCloseGenerationRef.current;
    closingPreviewRef.current = closingAsset.assetId;
    previewRestoringRef.current = restoreBrowsePosition;
    // Commit the viewer teardown before measuring the browse extent. Measuring
    // the still-open viewer restores against stale geometry; its next commit
    // can then clamp a deep scroll back to zero.
    flushSync(() => {
      setPreviewRestoring(restoreBrowsePosition);
      setPreviewCanvasReady(false);
      setPreviewAsset(null);
    });
    cancelWorkspaceViewportRestoreRef.current?.();
    cancelWorkspaceViewportRestoreRef.current = null;
    pendingViewportRestoreRef.current = null;
    const assetId = previewFocusReturnRef.current;
    const scrollSnapshot = previewScrollSnapshotRef.current;
    previewFocusReturnRef.current = null;
    previewScrollSnapshotRef.current = null;
    cancelPreviewViewRestoreRef.current?.();
    cancelPreviewViewRestoreRef.current = null;
    if (previewRestoreFrameRef.current !== null) {
      window.cancelAnimationFrame(previewRestoreFrameRef.current);
      previewRestoreFrameRef.current = null;
    }
    const settleRestoredFocus = (remaining: number): void => {
      if (closeGeneration !== previewCloseGenerationRef.current) return;
      const currentCanvas = workspaceCanvasRef.current;
      const restoredFocusTarget = currentCanvas?.querySelector<HTMLElement>(
        `[data-asset-id="${assetId ?? ""}"]`,
      );
      if (currentCanvas && restoredFocusTarget) {
        const canvasRect = currentCanvas.getBoundingClientRect();
        const cardRect = restoredFocusTarget.getBoundingClientRect();
        const cardIsVisible =
          cardRect.bottom > canvasRect.top &&
          cardRect.top < canvasRect.bottom &&
          cardRect.right > canvasRect.left &&
          cardRect.left < canvasRect.right;
        if (!cardIsVisible) {
          const cardTop =
            currentCanvas.scrollTop + cardRect.top - canvasRect.top;
          const cardBottom = cardTop + cardRect.height;
          const nextTop =
            cardTop < currentCanvas.scrollTop
              ? cardTop
              : cardBottom > currentCanvas.scrollTop + currentCanvas.clientHeight
                ? cardBottom - currentCanvas.clientHeight
                : currentCanvas.scrollTop;
          if (
            shouldApplyRestoredFocusScroll(
              lastPreviewRestoredTopRef.current,
              nextTop,
              currentCanvas.clientHeight,
            )
          ) {
            currentCanvas.scrollTo({
              left: Math.max(
                0,
                currentCanvas.scrollLeft + cardRect.left - canvasRect.left,
              ),
              top: Math.max(0, nextTop),
            });
          } else {
            logBrowseScrollWrite("settleRestoredFocus.skipped", currentCanvas, {
              nextTop: Math.round(nextTop),
              restoredTop: Math.round(lastPreviewRestoredTopRef.current),
            });
          }
        }
        if (remaining <= 0) {
          restoredFocusTarget.focus({ preventScroll: true });
          previewRestoreFrameRef.current = null;
          return;
        }
      } else if (!currentCanvas || remaining <= 0) {
        previewRestoreFrameRef.current = null;
        return;
      }
      previewRestoreFrameRef.current = window.requestAnimationFrame(() =>
        settleRestoredFocus(remaining - 1),
      );
    };
    if (restoreBrowsePosition) {
      const canvas = workspaceCanvasRef.current;
      if (canvas && scrollSnapshot) {
        armPreviewScrollHold(scrollSnapshot.scrollTop);
        logBrowseScrollWrite("closeAssetPreview.restore", canvas, {
          snapshotTop: Math.round(scrollSnapshot.scrollTop),
        });
        // REQ-VIEW-008 / Serpent-bd481f: wait until the live extent can hold
        // the captured offset. Two frames used to clamp a collapsed canvas
        // to scrollTop 0 and treat that as done.
        cancelPreviewViewRestoreRef.current = scheduleBrowseViewRestore({
          canvas,
          snapshot: scrollSnapshot,
          isCurrent: () => closeGeneration === previewCloseGenerationRef.current,
          onPositionReady: () => {
            if (closeGeneration === previewCloseGenerationRef.current) {
              setPreviewCanvasReady(true);
            }
          },
          onComplete: () => {
            if (closeGeneration !== previewCloseGenerationRef.current) return;
            cancelPreviewViewRestoreRef.current = null;
            armPreviewScrollHold(scrollSnapshot.scrollTop);
            previewRestoringRef.current = false;
            setPreviewRestoring(false);
            setPreviewCanvasReady(false);
            previewRestoreFrameRef.current = window.requestAnimationFrame(() =>
              settleRestoredFocus(12),
            );
          },
        });
      } else {
        previewRestoringRef.current = false;
        setPreviewRestoring(false);
        setPreviewCanvasReady(false);
        previewRestoreFrameRef.current = window.requestAnimationFrame(() =>
          settleRestoredFocus(12),
        );
      }
    }
    if (!restoreBrowsePosition) {
      clearPreviewScrollHold();
      setPreviewRestoring(false);
      setPreviewCanvasReady(false);
    }
    try {
      if (api && library) {
        await api.closePreview({
          libraryId: library.libraryId,
          assetId: closingAsset.assetId,
        });
      }
    } catch {
      // Closing the local viewer must still work while Main is shutting down.
    } finally {
      if (
        closingPreviewRef.current === closingAsset.assetId &&
        closeGeneration === previewCloseGenerationRef.current
      ) {
        closingPreviewRef.current = null;
      }
    }
  }, [api, armPreviewScrollHold, clearPreviewScrollHold, library, navHistoryRef, previewAsset, setNavHistoryUi, syncActiveWorkspaceTabLocation]);

  // Collection tree helper
  const collectionTree = useMemo(() => {
    const byParent = new Map<string | null, CollectionSummary[]>();
    for (const c of collections) {
      const key = c.parentId;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(c);
    }
    for (const children of byParent.values())
      children.sort((a, b) => a.position - b.position);
    return byParent;
  }, [collections]);

  const loadContent = useCallback(
    async (
      activeLibrary: RendererLibrarySummary,
      scope: AssetScope,
      opts?: {
        trashMode?: boolean;
        discovery?: SearchDefinition;
        searchScope?: SearchScope;
        showIgnored?: boolean;
        /** Navigation keeps sidebar data; mutations/library open opt in to refresh. */
        refreshSidebar?: boolean;
        /** Library replacement hydrates navigation before the new view is shown. */
        navigationPriority?: "normal" | "library-switch" | "mutation";
        /** Keep the workspace covered until the complete navigation snapshot is ready. */
        blockingLibraryLoad?: boolean;
        /** A tab/history transition may be superseded independently of the library. */
        navigationIsCurrent?: () => boolean;
        /** Folder recursion is captured with the request, not read after an await. */
        folderRecursive?: boolean;
        /** Return a read-only prepared page so its caller can commit page and route together. */
        deferCommit?: boolean;
        onPrepared?: (commit: () => void) => void;
      },
    ) => {
      if (!api) return;
      await showMissingLinkedPublishRef.current;
      const trashMode = opts?.trashMode ?? false;
      const includeIgnored = opts?.showIgnored ?? showIgnoredItems;
      const refreshSidebar = opts?.refreshSidebar ?? true;
      const browseScope: SearchScope | undefined =
        opts?.searchScope ??
        (trashMode
          ? { kind: "trash" }
          : folderBrowseScope(
              scope,
              opts?.folderRecursive ?? folderRecursiveRef.current,
            ));
      const viewSession = ensureLibraryView(activeLibrary.libraryId);
      if (!viewSession) return [];
      const navigationReadTicket = folderMutationProjectionGateRef.current.issueRead(viewSession);
      const libId = { libraryId: activeLibrary.libraryId };
      const generation = ++contentLoadGenerationRef.current;
      navigationHydrationAbortRef.current?.abort();
      const navigationHydrationAbort = new AbortController();
      navigationHydrationAbortRef.current = navigationHydrationAbort;
      const isCurrentLoad = () =>
        generation === contentLoadGenerationRef.current &&
        isCurrentLibraryView(viewSession) &&
        (opts?.navigationIsCurrent?.() ?? true);
      const includeLibraryCounts =
        refreshSidebar || trashMode || scope === "all" || scope === "root";
      // Post the primary browse request before sidebar/count hydration. The
      // Worker is a single synchronous SQLite owner; constructing the sidebar
      // Promise first used to put folders/tags/collections ahead of the page
      // the user is actually waiting to see (several hundred ms on 20k
      // libraries, and materially worse on network-backed libraries).
      const primaryAssetPromise = api.openBrowseSession({
        ...libId,
        query: opts?.discovery?.search ?? null,
        filters: opts?.discovery?.filters,
        scope: browseScope,
        sort: opts?.discovery?.sort,
        // Stage C.1: materialize the ordered scope once in Worker; later
        // pages reuse the opaque snapshot instead of rebuilding COUNT/scope SQL.
        limit: BROWSE_PAGE_SIZE,
        showIgnored: includeIgnored,
      });
      // Navigation hydration is one Worker read model. When it is not needed,
      // retain the old count-only fallback for mutation paths that explicitly
      // keep sidebar rows untouched. Both paths start after the primary browse
      // request, so sidebar work cannot win the Worker queue race.
      /**
       * The navigation summary is a library-scoped read model, not a load-scoped
       * one: it describes the whole library's folders, collections and counts.
       * Requiring the *load generation* to still match discarded summaries that
       * had already arrived successfully. On a library whose writes keep firing
       * browse-change reloads (a NAS library running thumbnail/palette jobs),
       * every load was superseded before it could apply the sidebar, so the
       * sidebar stayed permanently empty ("尚无托管或链接文件夹 / 尚无合集") behind
       * a loading overlay that never cleared.
       *
       * Scope it to the library/view and the local folder-mutation epoch. This
       * keeps useful summaries during background catalog activity while a
       * pre-mutation response cannot erase an immediate folder projection.
       */
      const isCurrentLibraryNavigation = () =>
        isCurrentLibraryView(viewSession)
        && (opts?.navigationIsCurrent?.() ?? true);
      let navigationSummaryApplied = false;
      const applyNavigationSummary = (summary: LibraryNavigationSummary) => {
        if (
          navigationSummaryApplied
          || !isCurrentLibraryNavigation()
          || !folderMutationProjectionGateRef.current.mayApply(
            navigationReadTicket,
            viewSession,
          )
        ) return false;
        navigationSummaryApplied = true;
        setAllAssetCount(summary.allAssetCount);
        setRootAssetCount(summary.rootAssetCount);
        setTrashedAssetCount(summary.trashedAssetCount);
        setFolders(summary.folders);
        setLinkedFolders(summary.linkedFolders);
        if (
          !promptedBatchRelinkLibraryIdsRef.current.has(activeLibrary.libraryId) &&
          extractOfflineLinkedRoots(summary.linkedFolders).length >= 2
        ) {
          promptedBatchRelinkLibraryIdsRef.current.add(activeLibrary.libraryId);
          setBatchLinkedRelinkPreview(null);
          setBatchLinkedRelinkOpen(true);
        }
        setTags(summary.tags);
        setCollections(summary.collections);
        setSmartCollections(summary.smartCollections);
        setTrashedFolders(summary.trashedFolders);
        const covers = summary.folderCovers ?? [];
        folderNavigationCoversRef.current = covers;
        setFolderNavigationCovers(covers);
        setFolderCustomCoverIds(new Set(covers.map((cover) => cover.folderId)));
        return true;
      };
      const loadNavigationSummary = () => {
        if (!isCurrentLibraryView(viewSession)) return Promise.resolve(undefined);
        return api.fetchLibraryNavigationSummary({
          ...libId,
          showIgnored: includeIgnored,
          includeTrashedFolders: trashMode,
        }).then((result) => {
          if (result.ok) {
            applyNavigationSummary(result.value);
          }
          return result;
        });
      };
      const navigationPromise = refreshSidebar
        ? primaryAssetPromise.then(
            (primaryResult) => {
              if (!primaryResult.ok) return undefined;
              if (opts?.blockingLibraryLoad) return loadNavigationSummary();
              return deferNavigationHydration(loadNavigationSummary, {
                signal: navigationHydrationAbort.signal,
                immediate: opts?.navigationPriority === "library-switch"
                  || opts?.navigationPriority === "mutation",
              });
            },
            () => undefined,
          )
        : Promise.resolve(undefined);
      const countPromise = !refreshSidebar && includeLibraryCounts
        ? Promise.all([
            trashMode || scope !== "all"
              ? api.searchAssets({ ...libId, query: null, limit: 1, offset: 0, showIgnored: includeIgnored })
              : Promise.resolve(undefined),
            trashMode || scope !== "root"
              ? api.searchAssets({
                  ...libId,
                  query: null,
                  limit: 1,
                  offset: 0,
                  scope: { kind: "folder", folderId: null, recursive: false },
                  showIgnored: includeIgnored,
                })
              : Promise.resolve(undefined),
            api.searchAssets({
              ...libId,
              query: null,
              limit: 1,
              offset: 0,
              scope: { kind: "trash" },
              showIgnored: includeIgnored,
            }),
          ])
        : Promise.resolve(undefined);
      const assetResult = await primaryAssetPromise;
      if (!isCurrentLoad()) return;
      if (!assetResult.ok) throw new LibraryOperationError(assetResult.error);

      let blockingNavigation: LibraryNavigationSummary | undefined;
      if (opts?.blockingLibraryLoad) {
        try {
          const navigationResult = await navigationPromise;
          if (!isCurrentLoad()) return;
          if (missingNavigationSummaryIsFailure({
            refreshSidebar,
            navigationResult,
          })) {
            throw new Error(t("toast.readAssetsFailed"));
          }
          if (navigationResult) {
            if (!navigationResult.ok) {
              throw new LibraryOperationError(navigationResult.error);
            }
            blockingNavigation = navigationResult.value;
          }
        } finally {
          if (navigationHydrationAbortRef.current === navigationHydrationAbort) {
            navigationHydrationAbortRef.current = null;
          }
        }
      }

      const commitPreparedContent = () => {
      // Ordinary browse scopes apply the canvas immediately and hydrate the
      // sidebar later. A library replacement is different: blockingNavigation
      // was read before this point, while the loading overlay still covers
      // every state update, so no partial library identity can be shown.
      // Serpent-sa65: beginPage owns the first summaries and starts the compact
      // real-asset layout fetch that gives the virtual canvas full geometry.
      // Serpent-2oga: drop stale failure badges when the list already has ready thumbs.
      setThumbnailFailures((current) => {
        if (current.size === 0) return current;
        const next = new Map(current);
        for (const asset of assetResult.value.items) {
          if (
            asset.thumbnailStatus === "ready" ||
            !assetSupportsThumbnail(asset)
          ) {
            next.delete(asset.assetId);
          }
        }
        return next.size === current.size ? current : next;
      });
      setSearchTotal(assetResult.value.total);
      setSearchOffset(assetResult.value.offset);
      setSearchSnippets(
        new Map(
          (assetResult.value.snippets ?? []).map((snippet) => [snippet.assetId, snippet.text]),
        ),
      );
      // Serpent-ws4k: register the paginated query so the scroll sentinel can
      // append the next page with the exact same scope/sort/filters.
      registerBrowseSearchPage(beginBrowsePageClearingSimilar, {
        libraryId: activeLibrary.libraryId,
        query: opts?.discovery?.search ?? null,
        filters: opts?.discovery?.filters,
        scope: browseScope,
        sort: opts?.discovery?.sort,
        showIgnored: includeIgnored,
        sessionId: assetResult.value.sessionId,
        target: trashMode ? "trash" : "assets",
        items: assetResult.value.items,
        total: assetResult.value.total,
        offset: assetResult.value.offset,
        snippets: assetResult.value.snippets,
      });

      if (blockingNavigation) {
        applyNavigationSummary(blockingNavigation);
        return assetResult.value.items;
      }

      // Progressive navigation hydration. A stale navigation response is
      // ignored just like a stale browse page and cannot repaint a newer
      // library/scope.
      void Promise.all([navigationPromise, countPromise])
        .then(([navigation, counts]) => {
          if (!isCurrentLoad()) return;
          if (navigation) {
            if (!navigation.ok) throw new LibraryOperationError(navigation.error);
            applyNavigationSummary(navigation.value);
            return;
          }
          if (!counts || !folderMutationProjectionGateRef.current.mayApply(navigationReadTicket, viewSession)) return;
          const [allResult, rootCountResult, trashCountResult] = counts;
          if (allResult && !allResult.ok) throw new LibraryOperationError(allResult.error);
          if (rootCountResult && !rootCountResult.ok) throw new LibraryOperationError(rootCountResult.error);
          if (!trashCountResult.ok) throw new LibraryOperationError(trashCountResult.error);
          if (allResult) setAllAssetCount(allResult.value.total);
          if (rootCountResult) setRootAssetCount(rootCountResult.value.total);
          setTrashedAssetCount(trashCountResult.value.total);
        })
        .catch((caught: unknown) => {
          if (!isCurrentLoad()) return;
          setError(toMessage(caught, t("toast.readAssetsFailed"), locale));
        })
        .finally(() => {
          if (navigationHydrationAbortRef.current === navigationHydrationAbort) {
            navigationHydrationAbortRef.current = null;
          }
        });
      };
      if (opts?.deferCommit) {
        opts.onPrepared?.(commitPreparedContent);
        return assetResult.value.items;
      }
      commitPreparedContent();
      return assetResult.value.items;
    },
    [
      api,
      beginBrowsePageClearingSimilar,
      ensureLibraryView,
      isCurrentLibraryView,
      locale,
      setError,
      showIgnoredItems,
      t,
    ],
  );

  const isPrimaryWindowRef = useRef<boolean>(
    resolveCurrentWindowSessionId() === "primary",
  );
  const processAssetDragStateRef = useRef<ProcessAssetDragBroadcast | null>(
    null,
  );

  useBrowserSessionRestore({
    api: api ?? null,
    shellApi,
    loadContent,
    setLibraryLoading,
    collectionRecursiveRef,
    folderRecursiveRef,
    setFolderRecursive,
    setLibrary,
    setShowTrash,
    setTrashedAssets,
    setAssetScope,
    setActiveTagId,
    setTagFilter,
    setActiveCollectionId,
    setActiveSmartCollectionId,
    setAssets,
    setSearchTotal,
    beginBrowsePage: beginBrowsePageClearingSimilar,
    setSelectedAssetId,
    setSelectedAssetIds,
    setAssetSelectionAnchor,
    setBrowserSessionReady,
    resetImportTargetFolderRef: managedImportTargetFolderIdRef,
    restoreWorkspaceTabs: restoreWorkspaceTabsForLibrary,
    pendingRestoredFocusRef,
    navHistoryRef,
    setNavHistoryUi,
    setUiState,
    setError,
  });
  useExtensionActiveContext({
    api: api ?? null,
    libraryId: library?.libraryId ?? null,
    showTrash,
    activeTagId,
    activeCollectionId,
    activeSmartCollectionId,
    assetScope,
  });
  useBrowserSessionPersist({
    library,
    browserSessionReady,
    selectedAsset,
    showTrash,
    activeTagId,
    tags,
    activeCollectionId,
    activeSmartCollectionId,
    assetScope,
    isPrimaryWindowRef,
  });
  usePendingRestoredAssetFocus({
    pendingRestoredFocusRef,
    workspaceCanvasRef,
    assets,
    trashedAssets,
    selectedAssetId,
  });
  usePendingAssetReveal({
    pendingRevealRef,
    assets,
    setSelectedAssetIds,
    setSelectedAssetId,
    setAssetSelectionAnchor,
    pendingRestoredFocusRef,
  });
  useExtensionSaveReveal({
    api: api ?? null,
    libraryId: library?.libraryId,
    chooseFolderRef,
    pendingRevealRef,
  });
  // Serpent-y0au: keep recent libraries warm on the no-library start surface.
  useEffect(() => {
    if (!api || library) return;
    void refreshRecentLibraries(null);
    // refreshRecentLibraries closes over library; null path is intentional.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh when api/library identity changes
  }, [api, library]);
  // Serpent-kipk: no-library surface is the shared create dialog (start phase),
  // full-window centered with backdrop — not a card inside the canvas.
  useEffect(() => {
    if (library) return;
    if (scriptSandboxPreviewOpen) return;
    // Keep the required start surface closed while any import flow owns the
    // foreground. The native ZIP picker can take long enough for the chooser
    // to close before its progress event arrives; without this guard the
    // no-library effect immediately remounts CreateDialog over the picker or
    // import progress (Serpent-o5j3).
    if (importLibraryChooserOpen || openLibraryChooserOpen || importValidated || importProgress || appSettingsOpen || busy) return;
    if (dialog === "library") return;
    queueMicrotask(() => {
      setDialogValue(t("shell.myLibrary"));
      setCreateLibraryPhase("start");
      setDialog("library");
    });
  }, [
    library,
    dialog,
    importLibraryChooserOpen,
    openLibraryChooserOpen,
    importValidated,
    importProgress,
    appSettingsOpen,
    busy,
    scriptSandboxPreviewOpen,
    t,
  ]);
  // Yield the required create surface while another full-window modal is up.
  useEffect(() => {
    if (library) return;
    if (!importLibraryChooserOpen && !openLibraryChooserOpen && !appSettingsOpen) return;
    if (dialog === "library") {
      queueMicrotask(() => setDialog(null));
    }
  }, [library, importLibraryChooserOpen, openLibraryChooserOpen, appSettingsOpen, dialog]);
  // Dismiss the auto-opened no-library surface once a library becomes available.
  // Do not close a menu-opened create dialog while a library is already open.
  useEffect(() => {
    if (!library) {
      hadLibraryRef.current = false;
      return;
    }
    if (!hadLibraryRef.current && dialog === "library") {
      setDialog(null);
      setCreateLibraryPhase("start");
    }
    hadLibraryRef.current = true;
  }, [library, dialog]);
  // MCP can switch the library behind an already-open renderer. Ordinary
  // renderer requests still update state from their response, so only tagged
  // MCP events (plus the legacy script-preview bootstrap path) are applied.
  useEffect(() => {
    if (!api) return;
    const handleLibraryClosed = createLibraryClosedHandler({
      snapshot: () => ({ libraryId: libraryRef.current?.libraryId ?? null, view: libraryViewSessionRef.current }),
      pendingCloseGenerations: (id) => pendingLibraryCloseFencesRef.current.get(id),
      queue: (task) => libraryTransitionLock(task),
      closePreview: () => closeAssetPreview(false),
      applyClosedUi: applyClosedLibraryUi,
      refreshRecentLibraries: () => refreshRecentLibraries(null),
      setClosing: () => setUiState("closing"),
      setIdle: () => setUiState("idle"),
      reportFailure: (caught) => setError(toMessage(caught, t("toast.closeFailed"), locale)),
    });
    return api.onLifecycle((event) => {
      if (event.type === 'worker.recovering') {
        setFileBatch(null);
        workerRecoveryStateRef.current = 'recovering';
        setWorkerRecoveryState('recovering');
        setWorkspaceNavigationPending(false);
        return;
      }
      if (event.type === 'worker.failed') {
        workerRecoveryStateRef.current = 'failed';
        setWorkerRecoveryState('failed');
        return;
      }
      if (event.type === 'worker.recovered') {
        workerRecoveryStateRef.current = 'ready';
        setWorkerRecoveryState('ready');
        if (event.failedLibraryIds.length > 0) setError(t('toast.workerRestoreFailed'));
        if (libraryRef.current && event.libraryIds.includes(libraryRef.current.libraryId)) {
          void reloadCurrentContentRef.current().catch((caught) => {
            setError(toMessage(caught, t('toast.readAssetsFailed'), locale));
          });
        }
        return;
      }
      if (event.type === "library.opening" && shouldDetachLibraryOnOpening(event)) {
        const applyLibraryOpening = async () => {
          // Clear the active library when the replacement starts. The old
          // viewer is closed asynchronously below, but the browse shell must
          // stop presenting the previous library while conversion runs.
          applyClosedLibraryUi();
          const transferKind = libraryTransferKindFromOperation(
            event.type === "library.opening" ? event.operation : undefined,
          );
          setLibraryTransferKind(transferKind);
          if (event.type === "library.opening" && event.operation === "open-eagle") {
            setNotice(t("progress.validatingEagleLibrary"));
          } else if (event.type === "library.opening" && event.operation === "open-billfish") {
            setNotice(t("progress.validatingBillfishLibrary"));
          }
          setImportProgress({
            type: "import.progress",
            importId: "",
            phase: "validate",
            cancelable: true,
            filesProcessed: 0,
            totalFiles: 0,
            bytesProcessed: 0,
            totalBytes: 0,
          });
          await closeAssetPreview(false);
        };
        // A normal Eagle/Billfish action emits this event from inside the
        // transition callback that initiated it. Re-entering the FIFO here
        // would deadlock, so execute that already-owned callback directly;
        // events arriving from MCP or another source are queued normally.
        const inlineOpeningOwnedByThisAction =
          event.source !== "mcp" &&
          libraryTransitionInlineOpeningRef.current === event.operation;
        void (inlineOpeningOwnedByThisAction
          ? applyLibraryOpening()
          : libraryTransitionLock(applyLibraryOpening));
        return;
      }
      if (event.type === "library.open-failed") {
        setImportProgress(null);
        setLibraryTransferKind("import");
        setLibraryTransferName("");
        return;
      }
      if (event.type === "library.closed") {
        handleLibraryClosed(event);
        return;
      }
      if (event.type !== "library.opened") return;
      const applyLibraryOpened = async () => {
        if (!shouldApplyLibraryLifecycleEvent({
          event,
          currentLibraryId: libraryRef.current?.libraryId,
          scriptSandboxPreviewOpen,
        })) return;
        try {
          beginLibraryTransition();
          await closeAssetPreview(false);
          clearLibraryScopedView();
          libraryRef.current = event.library;
          activateLibraryView(event.library.libraryId);
          setLibrary(event.library);
          api.setActiveContext(event.library.libraryId);
          if (uiStateRef.current !== "creating") {
            setLibraryLoading({ name: event.library.displayName });
          }
          await loadContent(event.library, "all", {
            navigationPriority: "library-switch",
            blockingLibraryLoad: true,
          });
          await refreshRecentLibraries(event.library.displayPath);
          setImportProgress(null);
          setLibraryTransferKind("import");
          setLibraryTransferName("");
        } catch (caught) {
          setError(toMessage(caught, t("toast.readAssetsFailed"), locale));
        } finally {
          setLibraryLoading(null);
        }
      };
      void libraryTransitionLock(applyLibraryOpened);
    });
    // loadContent is intentionally read from the current render; adding its
    // per-render function identity would resubscribe the lifecycle bridge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    api,
    activateLibraryView,
    beginLibraryTransition,
    clearLibraryClosePending,
    closeAssetPreview,
    library?.libraryId,
    locale,
    refreshRecentLibraries,
    resetWorkspaceTabs,
    scriptSandboxPreviewOpen,
    libraryTransitionLock,
    setError,
    setNotice,
    t,
  ]);
  useEffect(() => {
    if (!api) return;
    const effectLibraryId = library?.libraryId;
    const effectViewSession = effectLibraryId
      ? ensureLibraryView(effectLibraryId)
      : null;
    const isEffectLibraryCurrent = () =>
      effectViewSession !== null && isCurrentLibraryView(effectViewSession);
    const pending = new AssetThumbnailPatchQueue();
    const deferred = new DeferredVersionedThumbnailPatches();
    const pendingLayoutArtifactIds = new Map<string, string | null>();
    const dimensionPublications = new AssetDimensionPublicationTracker();
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (pending.size === 0 && pendingLayoutArtifactIds.size === 0) return;
      if (!isEffectLibraryCurrent()) {
        pending.clear();
        pendingLayoutArtifactIds.clear();
        return;
      }
      const queued = pending.drain();
      if (queued.size > 0) {
        const batch = resolveQueuedAssetThumbnailPatches(queued, assetsRef.current);
        const dimensionsForMembership = dimensionPublications.collect(assetsRef.current, batch);
        setAssets((current) => applyAssetThumbnailPatches(
          current, resolveQueuedAssetThumbnailPatches(queued, current),
        ));
        const geometryPatches = new Map<string, { width: number; height: number }>();
        const previewPatches = new Map<string, {
          previewKind: 'source' | null;
          previewRevisionId: string | null;
        }>();
        for (const [assetId, patch] of batch) {
          if (
            typeof patch.width === "number" &&
            patch.width > 0 &&
            typeof patch.height === "number" &&
            patch.height > 0
          ) {
            geometryPatches.set(assetId, {
              width: patch.width,
              height: patch.height,
            });
          }
          if (
            patch.previewKind !== undefined
            && patch.previewRevisionId !== undefined
          ) {
            previewPatches.set(assetId, {
              previewKind: patch.previewKind,
              previewRevisionId: patch.previewRevisionId,
            });
          }
        }
        if (geometryPatches.size > 0) {
          applyBrowseGeometryPatchesRef.current(geometryPatches);
        }
        if (dimensionsForMembership.length > 0) {
          syncBrowseFilterMembershipRef.current({
            kind: "dimensions",
            assets: dimensionsForMembership,
          });
        }
        if (previewPatches.size > 0) {
          applyBrowsePreviewPatchesRef.current(previewPatches);
        }
      }
      if (pendingLayoutArtifactIds.size > 0) {
        const layoutBatch = new Map(pendingLayoutArtifactIds);
        pendingLayoutArtifactIds.clear();
        const libraryId = library?.libraryId ?? "";
        setLayoutThumbnailArtifacts((current) => {
          const ids = current.libraryId === libraryId
            ? new Map(current.ids)
            : new Map<string, string>();
          for (const [assetId, artifactId] of layoutBatch) {
            if (artifactId) ids.set(assetId, artifactId);
            else ids.delete(assetId);
          }
          while (ids.size > 512) {
            const oldest = ids.keys().next().value as string | undefined;
            if (oldest === undefined) break;
            ids.delete(oldest);
          }
          return { libraryId, ids };
        });
      }
    };
    const queuePatch = (assetId: string, patch: AssetThumbnailPatch, expectedRevisionId?: string) => {
      pending.enqueue(assetId, patch, expectedRevisionId);
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(flush);
    };
    const replayDeferred = () => {
      if (!isEffectLibraryCurrent()) return;
      for (const item of deferred.takeFor(assetsRef.current)) {
        queuePatch(item.assetId, item.patch, item.expectedRevisionId);
      }
    };
    replayDeferredThumbnailPatchesRef.current = replayDeferred;
    const queueLayoutArtifactPatch = (
      assetId: string,
      artifactId: string | null,
    ) => {
      pendingLayoutArtifactIds.set(assetId, artifactId);
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(flush);
    };
    // Serpent-d0nv: a burst of cover thumbnail.ready events collapses into a
    // single folder-browse-entries re-fetch (one IPC for the current parent).
    let folderBrowseRefreshFrame = 0;
    const scheduleFolderBrowseRefresh = () => {
      if (folderBrowseRefreshFrame !== 0) return;
      folderBrowseRefreshFrame = window.requestAnimationFrame(() => {
        folderBrowseRefreshFrame = 0;
        if (!isEffectLibraryCurrent()) return;
        setFolderBrowseRefreshToken((token) => token + 1);
      });
    };
    const thumbnailSubscriptions = () => ({
      loadedAssetIds: new Set(assetsRef.current.map((asset) => asset.assetId)),
      visibleAssetIds: visibleWindowAssetIdsRef.current,
      selectedAssetId: selectedAssetIdRef.current ?? null,
      viewerAssetId: previewAssetRef.current?.assetId ?? null,
      folderCoverAssetIds: folderCoverCandidateAssetIdsRef.current,
    });
    const unsubscribe = api.onThumbnailEvent((event) => {
      if (event.libraryId !== effectLibraryId || !isEffectLibraryCurrent()) return;
      const subscriptions = thumbnailSubscriptions();
      if (event.type === "asset.dimensions.ready") {
        const currentAsset = assetsRef.current.find(
          (asset) => asset.assetId === event.assetId,
        );
        if (
          event.revisionId !== undefined
          && currentAsset
          && currentAsset.currentRevisionId !== event.revisionId
        ) return;
        const patch: AssetThumbnailPatch = {
          width: event.width,
          height: event.height,
          ...(event.previewKind === undefined
            ? {}
            : { previewKind: event.previewKind }),
          ...(event.previewRevisionId === undefined
            ? {}
            : { previewRevisionId: event.previewRevisionId }),
          ...(event.durationMs === undefined
            ? {}
            : { durationMs: event.durationMs }),
        };
        if (!currentAsset && event.revisionId !== undefined) {
          deferred.remember(event.assetId, patch, event.revisionId);
        }
        if (!shouldProjectThumbnailCompletion(event.assetId, subscriptions)) return;
        jobStatusCoordinatorRef.current?.noteActivity("media");
        queuePatch(event.assetId, patch, event.revisionId);
        return;
      }
      if (event.type === "asset.derived.ready") {
        // Secondary media work is deliberately delayed so it cannot compete
        // with the visible thumbnail wave. Refresh only the selected
        // Inspector metadata when that work completes; a full canvas reload
        // here would turn one palette into a library-wide render storm.
        if (
          (event.kind === "extract_metadata" || event.kind === "extract_palette") &&
          selectedAssetIdRef.current === event.assetId &&
          library &&
          isEffectLibraryCurrent()
        ) {
          jobStatusCoordinatorRef.current?.noteActivity("media");
          if (event.kind === "extract_metadata") {
            setExtractedMetadataRefreshKey((key) => key + 1);
          }
          void api
            .getAssetMetadata({
              libraryId: library.libraryId,
              assetId: event.assetId,
            })
            .then((result) => {
              if (
                result.ok &&
                selectedAssetIdRef.current === event.assetId &&
                isEffectLibraryCurrent()
              ) {
                applyLoadedMetadata(event.assetId, result.value);
              }
            })
            .catch(() => undefined);
        }
        return;
      }
      const cardEvents = expandThumbnailCardEvents(event);
      if (cardEvents.length === 0) return;
      jobStatusCoordinatorRef.current?.noteActivity("media");
      const failureUpdates = new Map<string, string | null>();
      for (const cardEvent of cardEvents) {
        if (!shouldProjectThumbnailCompletion(cardEvent.assetId, subscriptions)) {
          continue;
        }
        if (cardEvent.type === "asset.thumbnail.failed") {
          queueLayoutArtifactPatch(cardEvent.assetId, null);
          const suppressFailure = isBenignThumbnailErrorCode(cardEvent.errorCode);
          failureUpdates.set(
            cardEvent.assetId,
            suppressFailure ? null : (cardEvent.reason ?? t("toast.thumbnailFailed")),
          );
          if (!suppressFailure) {
            queuePatch(cardEvent.assetId, {
              thumbnailStatus: "failed",
              thumbnailArtifactId: null,
              ...(cardEvent.width === undefined ? {} : { width: cardEvent.width }),
              ...(cardEvent.height === undefined ? {} : { height: cardEvent.height }),
            });
          }
          continue;
        }
        if (cardEvent.artifactId) {
          queueLayoutArtifactPatch(cardEvent.assetId, cardEvent.artifactId);
        }
        failureUpdates.set(cardEvent.assetId, null);
        if (cardEvent.artifactId) {
          queuePatch(cardEvent.assetId, {
            thumbnailStatus: "ready",
            thumbnailArtifactId: cardEvent.artifactId,
            ...(cardEvent.width === undefined ? {} : { width: cardEvent.width }),
            ...(cardEvent.height === undefined ? {} : { height: cardEvent.height }),
            ...(cardEvent.durationMs === undefined
              ? {}
              : { durationMs: cardEvent.durationMs }),
            sequenceFrameArtifactId: cardEvent.artifactId,
          });
          if (folderCoverCandidateAssetIdsRef.current.has(cardEvent.assetId)) {
            scheduleFolderBrowseRefresh();
            if (effectLibraryId && cardEvent.artifactId) {
              const patched = patchFolderNavigationCoverArtifact(
                folderNavigationCoversRef.current,
                cardEvent.assetId,
                cardEvent.artifactId,
              );
              if (patched.changed) {
                folderNavigationCoversRef.current = patched.covers;
                setFolderNavigationCovers(patched.covers);
              }
            }
          }
        }
      }
      if (failureUpdates.size > 0) {
        setThumbnailFailures((failures) => {
          let next = failures;
          for (const [assetId, reason] of failureUpdates) {
            if (reason === null) {
              if (!next.has(assetId)) continue;
              if (next === failures) next = new Map(failures);
              next.delete(assetId);
              continue;
            }
            if (next === failures) next = new Map(failures);
            next.set(assetId, reason);
          }
          return next;
        });
      }
    });
    return () => {
      unsubscribe();
      deferred.clear();
      if (replayDeferredThumbnailPatchesRef.current === replayDeferred) {
        replayDeferredThumbnailPatchesRef.current = null;
      }
      if (frame !== 0) window.cancelAnimationFrame(frame);
      if (folderBrowseRefreshFrame !== 0) {
        window.cancelAnimationFrame(folderBrowseRefreshFrame);
      }
    };
  }, [
    api,
    applyLoadedMetadata,
    ensureLibraryView,
    isCurrentLibraryView,
    library,
    library?.libraryId,
    t,
  ]);
  useEffect(() => { replayDeferredThumbnailPatchesRef.current?.(); }, [assets]);
  useEffect(() => {
    if (!api || !library) return;
    const unsubscribeProgress = api.onAiProgress((event) => {
      if (event.libraryId !== library.libraryId) return;
      // Progress events already carry the counts; the fallback poll only needs
      // to learn that AI work exists (and stop backing off).
      jobStatusCoordinatorRef.current?.noteActivity("ai");
      // Serpent-u0tn: do not arm analyzing UI for background/import auto jobs
      // when no user-initiated batch size was set (JOBS-007 rollback residue).
      setAiJobs((current) =>
        current
          ? {
              ...current,
              queued: event.queued,
              running: event.running,
              succeeded: event.succeeded,
              failed: event.failed,
            }
          : {
              queued: event.queued,
              running: event.running,
              succeeded: event.succeeded,
              failed: event.failed,
              paused: 0,
              cancelled: 0,
              jobs: [],
            },
      );
      applyLiveAiProgressRef.current(event);
    });
    const unsubscribeCompleted = api.onAiCompleted((event) => {
      if (event.libraryId !== library.libraryId) return;
      jobStatusCoordinatorRef.current?.noteActivity("ai");
      // Refresh only — completion toast is owned by queue-drain (Serpent-4i18).
      void reloadCurrentContentRef.current();
      if (selectedAssetIdRef.current === event.assetId) {
        // Serpent-c9r3: refreshAfterAi refreshes the primary's metadata and
        // (for multi-selections) every selected asset's metadata, then
        // rebuilds the batch-edit Inspector model — without the rebuild the
        // multiEdit chips stay stale after a batch AI analysis completes.
        void refreshAfterAiRef.current(event.assetId);
      }
    });
    const unsubscribeCleared = api.onAiCleared((event) => {
      if (event.libraryId !== library.libraryId) return;
      setFilteredFolderCountRefreshToken((token) => token + 1);
      jobStatusCoordinatorRef.current?.noteActivity("ai");
      setAiContent(null);
      setNotice(t("toast.aiContentCleared", { count: event.affectedAssetCount }));
      // Serpent-c9r3: clearing AI must NOT disturb the browsing view, selection
      // or scroll position — so we deliberately do NOT call reloadCurrentContent
      // here (a full grid refetch resets the canvas). Grid cards carry no AI
      // badges, so skipping the grid reload leaves no visible AI residue. The
      // only surface that shows AI provenance is the Inspector, so refresh just
      // that: when the current selection (primary, or any member of a
      // multi-selection) was among the cleared assets, reload its metadata +
      // tags + AI content so the Inspector drops the stale AI description /
      // badge / tags / rating immediately instead of waiting for a reselect.
      const affected = new Set(event.affectedAssetIds);
      const selectedIds = selectedAssetIdsRef.current;
      const primary = selectedAssetIdRef.current;
      const selectedAffected =
        (primary != null && affected.has(primary)) ||
        selectedIds.some((id) => affected.has(id));
      if (selectedAffected && primary) {
        void refreshAfterAiRef.current(primary).then(() => {
          if (selectedAssetIdsRef.current.length >= 2) {
            rebuildAndApplyMultiEditRef.current([...selectedAssetIdsRef.current]);
          }
        });
      }
    });
    return () => {
      unsubscribeProgress();
      unsubscribeCompleted();
      unsubscribeCleared();
    };
  }, [api, library, locale, setError, setFatal, setNotice, t]);

  function syncNavHistoryUi() {
    // Keep the active tab's cached location at the shared cursor so the tab
    // strip reflects the live view (the tabs no longer own their histories).
    syncActiveWorkspaceTabLocation();
    setNavHistoryUi({
      canBack: navHistoryRef.current.canBack,
      canForward: navHistoryRef.current.canForward,
    });
  }

  function captureWorkspaceTabBrowseState(): WorkspaceTabBrowseState {
    return {
      searchValue,
      filters: {
        formatFilter,
        excludeFormatFilter,
        colorFilter,
        excludeColorFilter,
        colorSimilarity,
        tagFilter,
        tagFilterExpression,
        tagFilterMode,
        tagFilterLastValidExpression,
        excludeTagFilter,
        excludedTagFilter,
        includeAiTagFilter,
        tagFilterMatch,
        ratingFilter,
        excludeRatingFilter,
        includeAiRatingFilter,
        favoriteFilter,
        sourceUrlFilter,
        availabilityFilter,
        excludeAvailabilityFilter,
        widthRange,
        heightRange,
        aspectRatioRange,
        aspectRatioRanges,
        longEdgeRange,
        durationRange,
        dateFilter,
      },
      sortField,
      sortOrder,
      shuffleSeed,
      folderRecursive,
      collectionRecursive,
      showIgnoredItems,
    };
  }

  function beginWorkspaceNavigation(): () => boolean {
    findSimilarTokenRef.current += 1;
    const token = (workspaceTabTransitionRef.current += 1);
    workspaceHistoryReplayEpochRef.current += 1;
    return () => workspaceTabTransitionRef.current === token;
  }

  function beginWorkspaceNavigationRequest(
    historyMode: WorkspaceNavigationHistoryMode,
  ): WorkspaceNavigationRequest {
    folderMutationRefreshAbortRef.current?.abort();
    folderMutationRefreshAbortRef.current = null;
    findSimilarTokenRef.current += 1;
    const token = beginWorkspaceTabNavigation(historyMode);
    const request: WorkspaceNavigationRequest = {
      token,
      historyMode,
      isCurrent: () => isWorkspaceTabNavigationCurrent(token),
    };
    setWorkspaceNavigationPending(true);
    return request;
  }

  function createWorkspaceNavigationRequest(
    request: WorkspaceNavigationRequest | undefined,
    historyMode: WorkspaceNavigationHistoryMode = "push",
  ): WorkspaceNavigationRequest {
    return request ?? beginWorkspaceNavigationRequest(historyMode);
  }

  function applyWorkspaceLocationFlags(location: WorkspaceNavLocation): void {
    if (location.kind === "similar") return;
    setShowTrash(location.kind === "trash");
    setShowTagManagement(location.kind === "tag-management");
    setActivePluginSidebarViewId(
      location.kind === "plugin-sidebar" ? location.viewId : null,
    );
    setActiveTagId(location.kind === "tag" ? location.tagId : null);
    setActiveCollectionId(
      location.kind === "collection" ? location.collectionId : null,
    );
    setActiveSmartCollectionId(
      location.kind === "smart-collection" ? location.collectionId : null,
    );
    setAssetScope(location.kind === "folder" ? location.folderId : location.kind === "root" ? "root" : "all");
    if (location.kind === "trash") setTrashBrowseTombstoneId(location.tombstoneId);
  }

  /** Sidebar selection and chrome must move on the click, not after Worker SQL. */
  function acknowledgeWorkspaceNavigation(
    location: WorkspaceNavLocation,
    options?: { updateTabLocation?: boolean },
  ): void {
    applyWorkspaceLocationFlags(location);
    if (options?.updateTabLocation !== false) {
      setActiveWorkspaceTabLocationImmediate(location);
    }
    closeContextMenu();
  }

  function virtualLayoutSnapshotForCurrentViewport(): WorkspaceVirtualLayoutSnapshot | null {
    if (!virtualBrowseLayout) return null;
    const viewport = captureWorkspaceNavViewport(workspaceCanvasRef.current);
    const focusIndex = Math.round(
      viewport.scrollProgress * Math.max(0, virtualBrowseLayout.total - 1),
    );
    const activeDisplayIndexBySource = (() => {
      if (!shuffleOrder || shuffleOrder.length !== virtualBrowseLayout.total) {
        return null;
      }
      const inverse = new Map<number, number>();
      const halfWindow = 200;
      const start = Math.max(0, focusIndex - halfWindow);
      const end = Math.min(shuffleOrder.length, focusIndex + halfWindow);
      for (let display = start; display < end; display += 1) {
        inverse.set(shuffleOrder[display]!, display);
      }
      return inverse;
    })();
    const distanceToFocus = (sourceIndex: number): number => {
      if (!activeDisplayIndexBySource) return Math.abs(sourceIndex - focusIndex);
      const display = activeDisplayIndexBySource.get(sourceIndex);
      return display !== undefined
        ? Math.abs(display - focusIndex)
        : virtualBrowseLayout.total + Math.abs(sourceIndex - focusIndex);
    };
    const nearestIndices = (indices: Iterable<number>) =>
      [...indices]
        .sort((a, b) => distanceToFocus(a) - distanceToFocus(b))
        .slice(0, 240);
    const selectedGeometryIndices = new Set(
      nearestIndices(virtualBrowseLayout.geometryEntries.keys()),
    );
    const selectedAssetIndices = new Set(
      nearestIndices(virtualBrowseLayout.assetIdsByIndex.keys()),
    );
    const selectedEntryIndices = new Set(
      nearestIndices(virtualBrowseLayout.entries.keys()),
    );
    const selectedAssetIds = new Set(
      [...selectedAssetIndices].map((index) =>
        virtualBrowseLayout.assetIdsByIndex.get(index),
      ).filter((assetId): assetId is string => assetId !== undefined),
    );
    return {
      total: virtualBrowseLayout.total,
      geometryRevision: virtualBrowseLayout.geometryRevision,
      geometryEntries: [...virtualBrowseLayout.geometryEntries.entries()]
        .filter(([index]) => selectedGeometryIndices.has(index)),
      assetIdsByIndex: [...virtualBrowseLayout.assetIdsByIndex.entries()]
        .filter(([index]) => selectedAssetIndices.has(index)),
      entries: [...virtualBrowseLayout.entries.entries()]
        .filter(([index]) => selectedEntryIndices.has(index)),
      indexByAssetId: [...virtualBrowseLayout.indexByAssetId.entries()]
        .filter(([assetId]) => selectedAssetIds.has(assetId)),
    };
  }

  function captureWorkspaceRenderSnapshot(): WorkspaceRenderSnapshot | null {
    const history = navHistoryRef.current;
    const location = history.current.kind === "preview"
      ? (history.peek(-1) ?? { kind: "all" as const })
      : history.current;
    const virtualLayout = virtualLayoutSnapshotForCurrentViewport();
    if (!virtualLayout && browseLayout.length > 1_200) return null;
    const pageDescriptor = {
      sessionId: null,
      offset: searchOffset,
      pageSize: BROWSE_PAGE_SIZE,
      scopeKey: JSON.stringify(location),
      queryKey: searchValue.trim() || null,
    };
    const layout = virtualLayout ? [] : browseLayout;
    if (showTrash || location.kind === "trash") {
      return {
        kind: "trash",
        location: location.kind === "trash"
          ? location
          : { kind: "trash", tombstoneId: trashBrowseTombstoneId },
        items: trashedAssets.slice(0, 320),
        folders: trashedFolders.slice(0, 400),
        layout,
        virtualLayout,
        total: virtualBrowseLayout?.total ?? trashedAssetCount,
        pageDescriptor,
      };
    }
    if (showTagManagement || location.kind === "tag-management") {
      return { kind: "tag-management", location: { kind: "tag-management" } };
    }
    if (activePluginSidebarViewId || location.kind === "plugin-sidebar") {
      const viewId = location.kind === "plugin-sidebar"
        ? location.viewId
        : activePluginSidebarViewId!;
      return { kind: "plugin-sidebar", location: { kind: "plugin-sidebar", viewId } };
    }
    return {
      kind: "browse",
      location,
      items: assets.slice(0, 320),
      layout,
      virtualLayout,
      total: virtualBrowseLayout?.total ?? searchTotal ?? assets.length,
      snippets: [...searchSnippets.entries()].slice(0, 320),
      pageDescriptor,
    };
  }

  function captureWorkspaceTabContext() {
    workspaceHistoryReplayEpochRef.current += 1;
    if (workspaceHistoryReplayActiveRef.current) {
      return null;
    }
    return {
      viewport: captureWorkspaceNavViewport(workspaceCanvasRef.current),
      selectedAssetIds,
      selectedAssetId: selectedAssetId ?? null,
      browseState: captureWorkspaceTabBrowseState(),
      cachedTitle:
        workspaceTabPresentations.find(
          (tab) => tab.id === workspaceTabsState.activeTabId,
        )?.title ?? workspaceTitle(),
      renderSnapshot: captureWorkspaceRenderSnapshot(),
    };
  }

  function restoreCurrentWorkspaceHistoryViewport(
    viewport: WorkspaceNavViewport,
    isCurrent: () => boolean,
    onComplete?: () => void,
  ) {
    cancelWorkspaceViewportRestoreRef.current?.();
    const canvas = workspaceCanvasRef.current;
    if (!canvas) {
      onComplete?.();
      return;
    }
    cancelWorkspaceViewportRestoreRef.current = restoreWorkspaceNavViewport(
      canvas,
      viewport,
      isCurrent,
      onComplete,
    );
  }

  function applyWorkspaceTabBrowseState(state: WorkspaceTabBrowseState) {
    setSearchValue(state.searchValue);
    setFormatFilter(state.filters.formatFilter);
    setExcludeFormatFilter(state.filters.excludeFormatFilter);
    setColorFilter(state.filters.colorFilter);
    setColorSimilarity(state.filters.colorSimilarity ?? DEFAULT_COLOR_SIMILARITY);
    setExcludeColorFilter(state.filters.excludeColorFilter);
    const restoredTagExpression = resolveWorkspaceTagExpression(state.filters);
    setTagFilter(state.filters.tagFilter);
    setTagFilterExpression(restoredTagExpression);
    setTagFilterMode("expression");
    setTagFilterLastValidExpression(
      state.filters.tagFilterLastValidExpression?.trim()
        ? state.filters.tagFilterLastValidExpression
        : restoredTagExpression,
    );
    setExcludeTagFilter(state.filters.excludeTagFilter);
    setExcludedTagFilter(state.filters.excludedTagFilter ?? "");
    setIncludeAiTagFilter(state.filters.includeAiTagFilter);
    setTagFilterMatch(state.filters.tagFilterMatch);
    setRatingFilter(state.filters.ratingFilter);
    setExcludeRatingFilter(state.filters.excludeRatingFilter);
    setIncludeAiRatingFilter(state.filters.includeAiRatingFilter);
    setFavoriteFilter(state.filters.favoriteFilter);
    setSourceUrlFilter(state.filters.sourceUrlFilter);
    setAvailabilityFilter(state.filters.availabilityFilter);
    setExcludeAvailabilityFilter(state.filters.excludeAvailabilityFilter);
    setWidthRange({ ...state.filters.widthRange });
    setHeightRange({ ...state.filters.heightRange });
    setAspectRatioRange({ ...state.filters.aspectRatioRange });
    setAspectRatioRanges(state.filters.aspectRatioRanges.map((range) => ({ ...range })));
    setLongEdgeRange({ ...state.filters.longEdgeRange });
    setDurationRange({ ...state.filters.durationRange });
    setDateFilter(state.filters.dateFilter ?? null);
    setSortField(state.sortField);
    setSortOrder(state.sortOrder);
    setShuffleSeed(state.shuffleSeed);
    folderRecursiveRef.current = state.folderRecursive;
    setFolderRecursive(state.folderRecursive);
    collectionRecursiveRef.current = state.collectionRecursive;
    setCollectionRecursive(state.collectionRecursive);
    setShowIgnoredItems(state.showIgnoredItems);
  }

  function applyWorkspaceTabBrowseStateForNavigation(
    request: WorkspaceNavigationRequest,
  ) {
    const state = request.browseState;
    const tabId = request.browseStateTabId ?? null;
    const lastApplied = lastAppliedWorkspaceBrowseStateRef.current;
    if (
      !state ||
      (lastApplied?.tabId === tabId && lastApplied.state === state)
    ) return;
    lastAppliedWorkspaceBrowseStateRef.current = { tabId, state };
    skipDiscoveryReloadSignatureRef.current = JSON.stringify(
      queryDefinitionForWorkspaceBrowseState(state),
    );
    applyWorkspaceTabBrowseState(state);
  }

  function restoreVirtualBrowseLayoutSnapshot(
    snapshot: WorkspaceVirtualLayoutSnapshot | null,
  ): VirtualBrowseLayout | null {
    if (!snapshot) return null;
    const entries = new Map(snapshot.entries);
    const assetIdsByIndex = new Map(snapshot.assetIdsByIndex);
    const indexByAssetId = new Map(snapshot.indexByAssetId);
    return {
      total: snapshot.total,
      geometryRevision: snapshot.geometryRevision,
      geometryEntries: new Map(snapshot.geometryEntries),
      assetIdsByIndex,
      entries,
      indexByAssetId,
    };
  }

  function applyWorkspaceRenderSnapshot(snapshot: WorkspaceRenderSnapshot): void {
    applyWorkspaceLocationFlags(snapshot.location);
    if (snapshot.kind === "browse") {
      setAssets([...snapshot.items]);
      setBrowseLayout([...snapshot.layout]);
      setVirtualBrowseLayout(restoreVirtualBrowseLayoutSnapshot(snapshot.virtualLayout));
      setSearchTotal(snapshot.total);
      setSearchOffset(snapshot.pageDescriptor.offset);
      setSearchSnippets(new Map(snapshot.snippets));
      return;
    }
    if (snapshot.kind === "trash") {
      setTrashedAssets([...snapshot.items]);
      setTrashedFolders([...snapshot.folders]);
      setBrowseLayout([...snapshot.layout]);
      setVirtualBrowseLayout(restoreVirtualBrowseLayoutSnapshot(snapshot.virtualLayout));
      setTrashedAssetCount(snapshot.total);
      setSearchOffset(snapshot.pageDescriptor.offset);
      return;
    }
    setAssets([]);
    setBrowseLayout([]);
    setVirtualBrowseLayout(null);
  }

  function finishWorkspaceNavigation(
    request: WorkspaceNavigationRequest,
    viewport: WorkspaceNavViewport = {
      scrollTop: 0,
      scrollProgress: 0,
      scrollExtent: 0,
    },
  ): void {
    if (!request.isCurrent()) return;
    const canvas = workspaceCanvasRef.current;
    if (canvas) {
      // Content may already be committed (cached snapshot / history entry):
      // flush anything pending and place the offset now, still pre-paint.
      flushSync(() => {});
      const extent = Math.max(0, canvas.scrollHeight - canvas.clientHeight);
      canvas.scrollTop = resolveWorkspaceScrollTop(viewport, extent);
    }
    // Cancel any in-flight restore first (its onComplete would clear the
    // pending ref). Re-arm afterwards so the layout effect can place the
    // offset in the commit where new content paints.
    restoreCurrentWorkspaceHistoryViewport(viewport, request.isCurrent, () => {
      pendingViewportRestoreRef.current = null;
      if (request.isCurrent()) setWorkspaceNavigationPending(false);
    });
    pendingViewportRestoreRef.current = viewport;
  }

  async function restoreAllAssetsWorkspaceTab(isCurrent: () => boolean) {
    const request: WorkspaceNavigationRequest = {
      historyMode: "none",
      isCurrent,
      deferReveal: true,
    };
    await chooseFolder("all", { navigation: request });
    if (isCurrent()) finishWorkspaceNavigation(request);
  }

  async function restoreWorkspaceTabSession(
    tab: WorkspaceTabSession,
    isCurrent: () => boolean,
  ) {
    const current = tab.location;
    const previewBrowse =
      current.kind === "preview"
        ? browseEntryUnderPreview(navHistoryRef.current, tab.id)
        : null;
    const firstLocation = previewBrowse?.location ?? current;
    const targetViewport = previewBrowse?.viewport ?? tab.viewport;
    const pendingSelection = tab.browseState &&
      workspaceTabBrowseStateHasDiscoveryInput(tab.browseState)
      ? {
          selectedAssetIds: [...tab.selectedAssetIds],
          selectedAssetId: tab.selectedAssetId,
          isCurrent,
        }
      : null;
    const request: WorkspaceNavigationRequest = {
      historyMode: "none",
      isCurrent,
      deferReveal: true,
      ...(tab.browseState
        ? { browseState: tab.browseState, browseStateTabId: tab.id }
        : {}),
    };
    setWorkspaceNavigationPending(true);
    pendingWorkspaceTabSelectionRef.current = pendingSelection;
    pendingWorkspacePreviewRef.current =
      current.kind === "preview"
        ? { assetId: current.assetId, viewport: targetViewport, isCurrent }
        : null;
    const renderSnapshot = getWorkspaceRenderSnapshot(tab.id);
    if (
      renderSnapshot &&
      workspaceNavLocationsEqual(renderSnapshot.location, firstLocation)
    ) {
      // Commit the cached DOM and its scroll position before the browser paints;
      // the translucent hold layer must never expose the prior tab's offset.
      flushSync(() => {
        applyWorkspaceRenderSnapshot(renderSnapshot);
        applyWorkspaceTabBrowseStateForNavigation(request);
      });
      if (isCurrent()) {
        const canvas = workspaceCanvasRef.current;
        if (canvas) {
          const extent = Math.max(0, canvas.scrollHeight - canvas.clientHeight);
          canvas.scrollTop = resolveWorkspaceScrollTop(targetViewport, extent);
        }
      }
    }
    if (!isCurrent()) return;
    try {
      await applyWorkspaceLocation(firstLocation, request);
    } catch {
      if (isCurrent()) setWorkspaceNavigationPending(false);
    }
    if (!isCurrent()) {
      const pending = pendingWorkspacePreviewRef.current;
      if (current.kind === "preview" && pending?.assetId === current.assetId) {
        pendingWorkspacePreviewRef.current = null;
      }
      if (pendingWorkspaceTabSelectionRef.current === pendingSelection) {
        pendingWorkspaceTabSelectionRef.current = null;
      }
      return;
    }
    setSelectedAssetIds([...tab.selectedAssetIds]);
    setSelectedAssetId(tab.selectedAssetId ?? undefined);
    if (current.kind === "preview") {
      let target = [...visibleAssets, ...assets].find(
        (candidate) => candidate.assetId === current.assetId,
      );
      if (!target && api && library) {
        try {
          const loaded = await api.listAssets({
            libraryId: library.libraryId,
            assetIds: [current.assetId],
            recursive: true,
          });
          if (loaded.ok) {
            target = loaded.value[0];
          }
        } catch {
          // Fall through to pendingWorkspacePreviewRef effect when asset is unreachable.
        }
      }
      if (!isCurrent()) {
        pendingWorkspacePreviewRef.current = null;
        return;
      }
      if (target) {
        pendingWorkspacePreviewRef.current = null;
        openAssetPreview(target, { recordHistory: false });
      }
    }
    finishWorkspaceNavigation(request, targetViewport);
  }

  function recordNavigation(
    location: WorkspaceNavLocation,
    request: WorkspaceNavigationRequest,
  ) {
    if (!request.isCurrent() || request.historyMode !== "push") return;
    navHistoryRef.current.push(location);
    workspaceHistoryReplayActiveRef.current = false;
    syncNavHistoryUi();
  }

  async function applyWorkspaceLocation(
    location: WorkspaceNavLocation,
    request: WorkspaceNavigationRequest,
  ) {
    switch (location.kind) {
      case "all":
        await chooseFolder("all", { navigation: request });
        return;
      case "root":
        await chooseFolder("root", { navigation: request });
        return;
      case "folder":
        await chooseFolder(location.folderId, { navigation: request });
        return;
      case "tag":
        await chooseTag(location.tagId, request);
        return;
      case "collection":
        await chooseCollection(location.collectionId, location.recursive, request);
        return;
      case "smart-collection":
        await chooseSmartCollection(location.collectionId, request);
        return;
      case "trash":
        await enterTrashAt(location.tombstoneId, request);
        return;
      case "preview": {
        let target = [...visibleAssets, ...assets].find(
          (candidate) => candidate.assetId === location.assetId,
        );
        if (!target && api && library) {
          try {
            const loaded = await api.listAssets({
              libraryId: library.libraryId,
              assetIds: [location.assetId],
              recursive: true,
            });
            if (loaded.ok) {
              target = loaded.value[0];
            }
          } catch {
            // Fall through to dismissCurrent when asset is unreachable.
          }
        }
        if (target && request.isCurrent()) {
          openAssetPreview(target, { recordHistory: false });
        } else if (request.isCurrent()) {
          navHistoryRef.current.dismissCurrent();
          syncNavHistoryUi();
        }
        return;
      }
      case "tag-management":
        await enterTagManagement(request);
        return;
      case "plugin-sidebar":
        await enterPluginSidebarView(location.viewId, request);
        return;
      case "similar":
        await runFindSimilar(location.assetId, request);
        return;
    }
  }

  function enqueueWorkspaceHistoryReplay(operation: () => Promise<void>) {
    const requestedEpoch = workspaceHistoryReplayEpochRef.current;
    const pending = workspaceHistoryReplayQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (requestedEpoch !== workspaceHistoryReplayEpochRef.current) return;
        await operation();
      });
    workspaceHistoryReplayQueueRef.current = pending.catch(() => undefined);
    return pending;
  }

  async function replayWorkspaceHistoryStep(direction: "back" | "forward") {
    cancelWorkspaceViewportRestoreRef.current?.();
    cancelWorkspaceViewportRestoreRef.current = null;
    navHistoryRef.current.saveCurrentViewport(
      captureWorkspaceNavViewport(workspaceCanvasRef.current),
    );
    if (navHistoryRef.current.current.kind === "tag-management") {
      navHistoryRef.current.saveCurrentTagManagementState(
        tagManagementViewStateRef.current,
      );
    }
    // Sync the outgoing tab's cached location to the pre-replay cursor before
    // moving it, so a later switch/replay back to that tab lands where it was.
    saveWorkspaceTabContext();
    const leavingLocation = navHistoryRef.current.current;
    const leavingTabId = navHistoryRef.current.currentTabId;
    const browseUnderPreview =
      leavingLocation.kind === "preview"
        ? browseEntryUnderPreview(navHistoryRef.current, leavingTabId).location
        : null;
    const location =
      direction === "back"
        ? navHistoryRef.current.back()
        : navHistoryRef.current.forward();
    if (!location) return;
    workspaceHistoryReplayActiveRef.current = true;
    syncNavHistoryUi();
    const targetTabId = navHistoryRef.current.currentTabId;
    const targetViewport = navHistoryRef.current.currentViewport;
    let replayRequest: WorkspaceNavigationRequest | null = null;
    try {
      if (targetTabId !== workspaceTabsState.activeTabId) {
        // The step belongs to another tab: activate it and restore the entry's
        // recorded location. Replaying must not record a new history step.
        await selectWorkspaceTab(targetTabId, {
          location,
          viewport: targetViewport,
        });
      } else if (
        historyReplayClosesPreview({
          direction,
          leaving: leavingLocation,
          arriving: location,
          previewOpen: previewAsset != null,
          sameTab: true,
          browseUnderPreview,
        })
      ) {
        // REQ-VIEW-004: Back from the viewer is close-viewer, not a fresh
        // folder load. Reloading without browseState used to wipe tab filters.
        await closeAssetPreview(true, false);
      } else {
        replayRequest = {
          ...beginWorkspaceNavigationRequest("replay"),
          deferReveal: true,
        };
        await applyWorkspaceLocation(location, replayRequest);
        if (replayRequest.isCurrent()) {
          finishWorkspaceNavigation(replayRequest, targetViewport);
        }
      }
    } catch (caught) {
      if (replayRequest === null || replayRequest.isCurrent()) {
        setWorkspaceNavigationPending(false);
        setError(toMessage(caught, t("toast.readAssetsFailed"), locale));
      }
    } finally {
      workspaceHistoryReplayActiveRef.current = false;
    }
  }

  async function confirmLeaveDirtyPluginView(filter?: {
    readonly assetId?: string;
    readonly contributionId?: string;
    readonly activeFormatViewerOnly?: boolean;
  }): Promise<boolean> {
    const activeFormatViewerDirty =
      previewUsesFormatViewerRef.current && previewAssetRef.current
        ? (findDirtyPluginView({ assetId: previewAssetRef.current.assetId })
          ?? (matchedFormatViewerForPreview
            ? findDirtyPluginView({ contributionId: matchedFormatViewerForPreview.id })
            : null))
        : null;
    const activeDirty = filter?.activeFormatViewerOnly
      ? activeFormatViewerDirty
      : filter && (filter.assetId !== undefined || filter.contributionId !== undefined)
        ? findDirtyPluginView(filter)
        : (activeFormatViewerDirty
          ?? (activePluginSidebarViewId
            ? findDirtyPluginView({ contributionId: activePluginSidebarViewId })
            : null));

    if (!activeDirty) return true;
    const decision = await new Promise<"save" | "discard" | "cancel">((resolve) => {
      setUnsavedPluginPrompt({
        label: activeDirty.label,
        saving: false,
        entry: activeDirty,
        resolve,
      });
    });
    if (decision === "cancel") return false;
    clearDirtyPluginView(activeDirty.key);
    return true;
  }
  const confirmLeaveDirtyPluginViewRef = useRef(confirmLeaveDirtyPluginView);
  confirmLeaveDirtyPluginViewRef.current = confirmLeaveDirtyPluginView;

  function getDirtyFilterForClosingTab(tabId: string): {
    readonly assetId?: string;
    readonly contributionId?: string;
  } | undefined {
    const targetTab = workspaceTabsState.tabs.find((tItem) => tItem.id === tabId);
    if (!targetTab) return undefined;
    if (targetTab.location.kind === "preview") {
      return { assetId: targetTab.location.assetId };
    }
    if (targetTab.location.kind === "plugin-sidebar") {
      const viewId = targetTab.location.viewId;
      const keptByOtherTab = workspaceTabsState.tabs.some(
        (tItem) =>
          tItem.id !== tabId &&
          tItem.location.kind === "plugin-sidebar" &&
          tItem.location.viewId === viewId,
      );
      return keptByOtherTab ? undefined : { contributionId: viewId };
    }
    return undefined;
  }

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (getDirtyPluginViews().length > 0) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  async function goWorkspaceBack() {
    const ok = await confirmLeaveDirtyPluginView();
    if (!ok) return;
    return enqueueWorkspaceHistoryReplay(() =>
      replayWorkspaceHistoryStep("back"),
    );
  }

  async function goWorkspaceForward() {
    const ok = await confirmLeaveDirtyPluginView();
    if (!ok) return;
    return enqueueWorkspaceHistoryReplay(() =>
      replayWorkspaceHistoryStep("forward"),
    );
  }

  async function refreshRecentLibraries(currentLibraryPath?: string | null) {
    if (!api) return;
    try {
      const result = await api.listRecent();
      if (!result.ok) return;
      setRecentLibraries(
        buildRecentLibraryMenuEntries(
          result.value,
          currentLibraryPath === undefined
            ? (library?.displayPath ?? null)
            : currentLibraryPath,
        ),
      );
    } catch {
      // 最近资源库列表读取失败不影响菜单主功能，保持现有列表。
    }
  }

  async function runLibraryOperation(kind: "create" | "open") {
    if (!api) return;
    if (kind === "open") {
      const chosen = await api.chooseLibraryPath();
      if (!chosen.ok || chosen.value === null) return;
      const libraryPath = chosen.value;
      await runLibraryOpenPipeline(
        "opening",
        () => api.open({ libraryPath }),
        t("toast.libraryOpFailed"),
        undefined,
        null,
        { selectedLibraryPath: libraryPath },
      );
      return;
    }
    if (libraryLocationOperationRef.current) return;
    libraryLocationOperationRef.current = true;
    const displayName = dialogValue.trim();
    try {
      // Choosing a location does not start a library transition. Keep the
      // current view intact until the native dialog has actually succeeded.
      const chosen = await api.chooseCreateLocation();
      if (!chosen.ok) {
        if (chosen.error.code !== "CANCELLED") {
          showBlockingError(
            t("dialog.blockingError.libraryCreateFailed"),
            toMessage(chosen.error, t("toast.libraryOpFailed"), locale),
          );
        }
        return;
      }
      if (chosen.value === null) return;
      const selection = chosen.value;
      await runLibraryOpenPipeline(
        "creating",
        () => {
          setDialog(null);
          return api.create({ displayName, selectionToken: selection });
        },
        t("toast.libraryOpFailed"),
        undefined,
        displayName || null,
      );
    } catch (caught) {
      showBlockingError(
        t("dialog.blockingError.libraryCreateFailed"),
        toMessage(caught, t("toast.libraryOpFailed"), locale),
      );
    } finally {
      libraryLocationOperationRef.current = false;
    }
  }

  async function runInlineLibraryOpening<T>(
    operation: "open-eagle" | "open-billfish",
    action: () => Promise<T>,
  ): Promise<T> {
    let result!: T;
    await libraryTransitionLock(async () => {
      libraryTransitionInlineOpeningRef.current = operation;
      try {
        result = await action();
      } finally {
        if (libraryTransitionInlineOpeningRef.current === operation) {
          libraryTransitionInlineOpeningRef.current = null;
        }
      }
    });
    return result;
  }

  async function openEagleLibrary(sourceKind?: "library" | "pack") {
    if (!api) return;
    // A real transfer has a Worker importId. The synthetic opening spinner uses
    // an empty id; if it was left behind after a failed destination, allow retry
    // instead of trapping the user on "validating…".
    if (importProgress?.importId) return;
    if (libraryTransitionLock.hasTransitionPending() || !(await confirmLibrarySwitch())) return;
    setImportProgress(null);
    setDialog(null);
    const inspect = await runInlineLibraryOpening(
      "open-eagle",
      () => api.inspectEagle(sourceKind ? { sourceKind } : undefined),
    );
    if (!inspect.ok) {
      setImportProgress(null);
      if (inspect.error.code === "CANCELLED") return;
      showBlockingError(
        t("dialog.blockingError.libraryOpenFailed"),
        toMessage(
          new LibraryOperationError(inspect.error),
          t("toast.openRecentFailed"),
          locale,
        ),
      );
      return;
    }
    setImportProgress(null);
    setDialogValue(inspect.value.displayName);
    setCreateLibraryPhase("eagle");
    setDialog("library");
  }

  function cancelEagleInspectFlow() {
    void api?.cancelInspectEagle();
    setCreateLibraryPhase("start");
  }

  async function submitEagleLibraryName() {
    if (!api) return;
    const displayName = dialogValue.trim();
    if (!displayName) return;
    setDialog(null);
    setLibraryTransferKind("open-eagle");
    setLibraryTransferName(displayName);
    try {
      await runLibraryOpenPipeline(
        "opening",
        () => api.openEagle({ displayName }),
        t("toast.openRecentFailed"),
        "open-eagle",
        displayName,
      );
    } finally {
      setCreateLibraryPhase("start");
    }
  }

  async function openBillfishLibrary(sourceKind?: "library" | "pack") {
    if (!api) return;
    if (importProgress?.importId) return;
    if (libraryTransitionLock.hasTransitionPending() || !(await confirmLibrarySwitch())) return;
    setImportProgress(null);
    setDialog(null);
    const inspect = await runInlineLibraryOpening(
      "open-billfish",
      () => api.inspectBillfish(sourceKind ? { sourceKind } : undefined),
    );
    if (!inspect.ok) {
      setImportProgress(null);
      if (inspect.error.code === "CANCELLED") return;
      showBlockingError(
        t("dialog.blockingError.libraryOpenFailed"),
        toMessage(
          new LibraryOperationError(inspect.error),
          t("toast.openRecentFailed"),
          locale,
        ),
      );
      return;
    }
    // The Main process detached the previous library while it inspected the
    // selected pack. The name form is now user input, not an active load.
    setImportProgress(null);
    setDialogValue(inspect.value.displayName);
    setCreateLibraryPhase("billfish");
    setDialog("library");
  }

  function cancelBillfishInspectFlow() {
    void api?.cancelInspectBillfish();
    setImportProgress(null);
    setCreateLibraryPhase("start");
  }

  async function submitBillfishLibraryName() {
    if (!api) return;
    const displayName = dialogValue.trim();
    if (!displayName) return;
    setDialog(null);
    setLibraryTransferKind("open-billfish");
    setLibraryTransferName(displayName);
    try {
      await runLibraryOpenPipeline(
        "opening",
        () => api.openBillfish({ displayName }),
        t("toast.openRecentFailed"),
        "open-billfish",
        displayName,
      );
    } finally {
      setCreateLibraryPhase("start");
    }
  }

  async function revealRecoveryReport() {
    if (!api || !library) return;
    setError(null);
    const result = await api.revealRecoveryReport({ libraryId: library.libraryId });
    if (!result.ok) {
      setError(toMessage(new LibraryOperationError(result.error), t("library.recoveryOpenReportFailed"), locale));
    }
  }

  const recentLibrariesRef = useRef(recentLibraries);
  recentLibrariesRef.current = recentLibraries;
  const openRecentLibrary = useCallback(
    async (libraryPath: string) => {
      if (!api) return;
      const recent = recentLibrariesRef.current.find(
        (entry) => entry.path === libraryPath,
      );
      await runLibraryOpenPipeline(
        "opening",
        () => api.openRecent({ path: libraryPath }),
        t("toast.openRecentFailed"),
        undefined,
        recent?.name ?? null,
        { selectedLibraryPath: libraryPath },
      );
    },
    // Stable identity: the native menu effect above subscribes once, and the
    // pipeline reads live state through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, runLibraryOpenPipeline],
  );

  async function runLibraryOpenPipeline(
    busyState: "creating" | "opening",
    action: () => Promise<LibraryApiResult<RendererLibrarySummary>>,
    failureMessage: string,
    inlineOpeningOperation?: "open-eagle" | "open-billfish",
    loadingName?: string | null,
    openOptions?: {
      selectedLibraryPath?: string | null;
      skipSwitchConfirm?: boolean;
    },
  ) {
    if (!api) return;
    // A second library choice is safe to queue behind the current transition;
    // silently dropping it made a fast switch look like a frozen switcher.
    if (!openOptions?.skipSwitchConfirm && !(await confirmLibrarySwitch(true))) return;
    // Opening, closing, and deleting a library all replace the renderer's
    // active identity. Keep their request, UI teardown, and ref updates in one
    // order; otherwise a close clicked while an open is resolving can close
    // the replacement or restore the wrong browse scope.
    await libraryTransitionLock(async () => {
      if (inlineOpeningOperation) {
        libraryTransitionInlineOpeningRef.current = inlineOpeningOperation;
      }
      setError(null);
      setUiState(busyState);
      if (busyState !== "creating" && !inlineOpeningOperation) {
        setLibraryLoading({ name: loadingName ?? null });
      }
      beginLibraryTransition();
      const previousLibraryId = libraryRef.current?.libraryId;
      const libraryApi = api;
      let opened = false;
      try {
        const result = await action();
        if (!result.ok) {
          if (result.error.code === "CANCELLED") {
            setImportProgress(null);
            return;
          }
          throw new LibraryOperationError(result.error);
        }
        setLibraryLoading({ name: result.value.displayName });
        // Opening/creating can replace the entire browse scope while a
        // two-frame viewer restoration is still pending. Cancel only after
        // the picker succeeds so cancelling the picker leaves the current
        // viewer untouched.
        await closeAssetPreview(false);
        opened = true;
        clearLibraryScopedView();
        libraryRef.current = result.value;
        activateLibraryView(result.value.libraryId);
        setLibrary(result.value);
        api?.setActiveContext(result.value.libraryId);
        // Publish the replacement and queue its first browse request before
        // closing the old handle. The Worker owns SQLite, so the replacement
        // can be read while old-library cleanup drains in parallel; the
        // loading overlay stays up until the new navigation snapshot is ready.
        const firstPagePromise = loadContent(result.value, "all", {
          navigationPriority: "library-switch",
          blockingLibraryLoad: true,
        });
        const previousLibraryWillClose =
          previousLibraryId !== undefined &&
          previousLibraryId !== result.value.libraryId;
        const previousCloseGeneration = previousLibraryWillClose
          ? markLibraryClosePending(previousLibraryId!)
          : undefined;
        const previousClosePromise = previousLibraryWillClose
          ? libraryApi.close({ libraryId: previousLibraryId! })
          : undefined;
        if (previousClosePromise) {
          void previousClosePromise
            .then((closeResult) => {
              if (!closeResult.ok) {
                setWarning(t("toast.previousLibraryCloseFailed"));
              }
            })
            .catch(() => {
              setWarning(t("toast.previousLibraryCloseFailed"));
            })
            .finally(() => {
              if (previousCloseGeneration !== undefined) {
                clearLibraryClosePending(
                  previousLibraryId!,
                  previousCloseGeneration,
                );
              }
            });
        }
        await firstPagePromise;
        await refreshRecentLibraries(result.value.displayPath);
        setImportProgress(null);
        setLibraryTransferKind("import");
        setLibraryTransferName("");
      } catch (caught) {
        setImportProgress(null);
        setLibraryTransferKind("import");
        setLibraryTransferName("");
        const failureCode =
          caught instanceof LibraryOperationError ? caught.code : undefined;
        pendingAlreadyOpenPathRef.current =
          failureCode === "LIBRARY_ALREADY_OPEN"
            ? (openOptions?.selectedLibraryPath ?? null)
            : null;
        showBlockingError(
          busyState === "creating"
            ? t("dialog.blockingError.libraryCreateFailed")
            : t(libraryOpenBlockingTitleKey(failureCode)),
          toMessage(caught, failureMessage, locale),
          { alreadyOpen: failureCode === "LIBRARY_ALREADY_OPEN" },
        );
        // Serpent-s0oq: opening an invalid library removes it from the recent
        // store in Main — refresh so the switcher menu and the no-library
        // create dialog both drop it immediately. Same-catalog identity is
        // not invalid; keep the current recents list as-is.
        if (failureCode !== "LIBRARY_ALREADY_OPEN") {
          void refreshRecentLibraries();
        }
      } finally {
        if (
          inlineOpeningOperation &&
          libraryTransitionInlineOpeningRef.current === inlineOpeningOperation
        ) {
          libraryTransitionInlineOpeningRef.current = null;
        }
        setLibraryLoading(null);
        setUiState(opened ? "ready" : "idle");
        if (!opened) {
          setImportProgress(null);
          setLibraryTransferKind("import");
          setLibraryTransferName("");
        }
      }
    });
  }

  function confirmAlreadyOpenLibrarySwitch() {
    const nextPath = pendingAlreadyOpenPathRef.current;
    pendingAlreadyOpenPathRef.current = null;
    dismissFatalAlert();
    if (!nextPath || !api) return;
    void runLibraryOpenPipeline(
      "opening",
      () => api.open({ libraryPath: nextPath, replaceExisting: true }),
      t("toast.libraryOpFailed"),
      undefined,
      null,
      { selectedLibraryPath: nextPath, skipSwitchConfirm: true },
    );
  }

  function clearDiscoveryControls() {
    setSearchValue("");
    setFormatFilter("");
    setExcludeFormatFilter(false);
    setColorFilter("");
    setExcludeColorFilter(false);
    setTagFilter("");
    setTagFilterExpression("");
    setTagFilterLastValidExpression("");
    setTagFilterMode("expression");
    setExcludeTagFilter(false);
    setExcludedTagFilter("");
    setIncludeAiTagFilter(true);
    setRatingFilter("");
    setExcludeRatingFilter(false);
    setIncludeAiRatingFilter(true);
    setFavoriteFilter("any");
    setSourceUrlFilter("any");
    setAvailabilityFilter("any");
    setExcludeAvailabilityFilter(false);
    setWidthRange({ min: "", max: "", exclude: false });
    setHeightRange({ min: "", max: "", exclude: false });
    setAspectRatioRange({ min: "", max: "", exclude: false });
    setAspectRatioRanges([]);
    setDurationRange({ min: "", max: "", exclude: false });
    setLongEdgeRange({ min: "", max: "", exclude: false });
    setDateFilter(null);
    hadDiscoveryInput.current = false;
  }

  function clearDiscoveryFiltersOnly() {
    setFormatFilter("");
    setExcludeFormatFilter(false);
    setColorFilter("");
    setExcludeColorFilter(false);
    clearTagDiscoveryFilter({ setTagFilter, setTagFilterExpression,
      setTagFilterLastValidExpression, setExcludeTagFilter, setExcludedTagFilter, setActiveTagId });
    setTagFilterMode("expression");
    setIncludeAiTagFilter(true);
    setRatingFilter("");
    setExcludeRatingFilter(false);
    setIncludeAiRatingFilter(true);
    setFavoriteFilter("any");
    setSourceUrlFilter("any");
    setAvailabilityFilter("any");
    setExcludeAvailabilityFilter(false);
    setWidthRange({ min: "", max: "", exclude: false });
    setHeightRange({ min: "", max: "", exclude: false });
    setAspectRatioRange({ min: "", max: "", exclude: false });
    setAspectRatioRanges([]);
    setDurationRange({ min: "", max: "", exclude: false });
    setLongEdgeRange({ min: "", max: "", exclude: false });
    setDateFilter(null);
  }

  function clearDiscoveryFilter(id: ClearableFilterId) {
    switch (id) {
      case "all":
        clearDiscoveryFiltersOnly();
        return;
      case "color":
        setColorFilter("");
        setExcludeColorFilter(false);
        return;
      case "format":
        setFormatFilter("");
        setExcludeFormatFilter(false);
        return;
      case "tag":
        clearTagDiscoveryFilter({ setTagFilter, setTagFilterExpression,
          setTagFilterLastValidExpression, setExcludeTagFilter, setExcludedTagFilter, setActiveTagId });
        return;
      case "rating":
        setRatingFilter("");
        setExcludeRatingFilter(false);
        return;
      case "favorite":
        setFavoriteFilter("any");
        return;
      case "source_url":
        setSourceUrlFilter("any");
        return;
      case "availability":
        setAvailabilityFilter("any");
        setExcludeAvailabilityFilter(false);
        return;
      case "aspect_ratio":
        setAspectRatioRange({ min: "", max: "", exclude: false });
        setAspectRatioRanges([]);
        return;
      case "long_edge":
        setLongEdgeRange({ min: "", max: "", exclude: false });
        return;
      case "width":
        setWidthRange({ min: "", max: "", exclude: false });
        return;
      case "height":
        setHeightRange({ min: "", max: "", exclude: false });
        return;
      case "duration":
        setDurationRange({ min: "", max: "", exclude: false });
        return;
      case "asset_date":
        setDateFilter(null);
        return;
    }
  }

  async function chooseFolder(
    scope: AssetScope,
    options?: {
      refreshSidebar?: boolean;
      blockingNavigation?: boolean;
      navigation?: WorkspaceNavigationRequest;
    },
  ) {
    if (!library) return;
    const request = createWorkspaceNavigationRequest(options?.navigation);
    if (!request.isCurrent()) return;
    if (request.historyMode === "push") saveCurrentWorkspaceHistoryViewport();
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const folderId = scope === "all" || scope === "root" ? undefined : scope;
    const recursive = request.browseState
      ? request.browseState.folderRecursive
      : scope !== "all" && scope !== "root"
        ? isFolderRecursiveEnabled(folderRecursivePrefs, targetLibraryId, scope)
        : false;
    acknowledgeWorkspaceNavigation(
      scope === "all"
        ? { kind: "all" }
        : scope === "root"
          ? { kind: "root" }
          : { kind: "folder", folderId: scope },
      { updateTabLocation: request.historyMode === "push" },
    );
    folderRecursiveRef.current = recursive;
    setFolderRecursive(recursive);
    managedImportTargetFolderIdRef.current = folderId;
    let commitPreparedContent: (() => void) | undefined;
    try {
      // REQ-VIEW-004: leave the browse affiliate viewer when the browse scope changes.
      await closeAssetPreview(false, request.historyMode === "push");
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      await loadContent({ ...library, libraryId: targetLibraryId }, scope, {
        showIgnored: request.browseState?.showIgnoredItems ?? showIgnoredItems,
        folderRecursive: recursive,
        discovery: queryDefinitionForNavigationRequest(request),
        // Ordinary navigation keeps sidebar queries out of the hot path for
        // large libraries. A destructive mutation that removed the current
        // folder opts in once so the deleted row cannot remain visible.
        refreshSidebar:
          options?.refreshSidebar ??
          (scope === "all" || scope === "root" || scope === assetScope),
        blockingLibraryLoad: options?.blockingNavigation,
        navigationIsCurrent: request.isCurrent,
        deferCommit: true,
        onPrepared: (commit) => {
          commitPreparedContent = commit;
        },
      });
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      if (!commitPreparedContent) {
        setWorkspaceNavigationPending(false);
        return;
      }

      // Commit the prepared browse page and its route in one React batch. The
      // old committed canvas remains untouched while Worker reads are pending.
      resetBrowsePaginationPreservingVisibleLayout();
      commitPreparedContent();
      applyWorkspaceTabBrowseStateForNavigation(request);
      closeContextMenu();
      setShowTrash(false);
      setShowTagManagement(false);
      setActivePluginSidebarViewId(null);
      setAssetScope(scope);
      if (folderId && request.historyMode === "push" && (scope !== assetScope || activeCollectionId || activeSmartCollectionId || activeTagId || showTrash || showTagManagement)) {
        recordFolderVisit(targetLibraryId, folderId);
      }
      folderRecursiveRef.current = recursive;
      setFolderRecursive(recursive);
      clearAssetSelection();
      setActiveTagId(null);
      setActiveCollectionId(null);
      setActiveSmartCollectionId(null);
      resetDiscoveryIfNavigationReplacesLive(request);
      managedImportTargetFolderIdRef.current = folderId;
      api?.setActiveContext(targetLibraryId, folderId);
      setUiState("ready");
      recordNavigation(
        scope === "all"
          ? { kind: "all" }
          : scope === "root"
            ? { kind: "root" }
            : { kind: "folder", folderId: scope },
        request,
      );
      if (!request.deferReveal) finishWorkspaceNavigation(request);
    } catch (caught) {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.readAssetsFailed"), locale));
        setWorkspaceNavigationPending(false);
        setUiState("ready");
      }
    }
  }
  chooseFolderRef.current = chooseFolder;

  function resolveFolderWorkspaceLocation(folderId: string): WorkspaceNavLocation {
    return folderId === "all"
      ? { kind: "all" }
      : folderId === "root" || isLibraryRootFolderId(folderId)
        ? { kind: "root" }
        : { kind: "folder", folderId };
  }

  function openFolderInNewTab(folderId: string) {
    void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
      if (!ok) return;
      setSelectedFolderIds([]);
      void addWorkspaceTab(resolveFolderWorkspaceLocation(folderId));
    });
  }

  function openCollectionInNewTab(collectionId: string) {
    void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
      if (!ok) return;
      void addWorkspaceTab({
        kind: "collection",
        collectionId,
        recursive: collectionRecursiveRef.current,
      });
    });
  }

  function openSmartCollectionInNewTab(collectionId: string) {
    void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
      if (!ok) return;
      void addWorkspaceTab({ kind: "smart-collection", collectionId });
    });
  }

  function openTagManagementInNewTab() {
    void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
      if (!ok) return;
      void addWorkspaceTab({ kind: "tag-management" });
    });
  }

  async function enterTrash() {
    await enterTrashAt(null);
  }

  async function enterTrashAt(
    tombstoneId: string | null,
    navigation?: WorkspaceNavigationRequest,
  ) {
    if (!library) return;
    const request = createWorkspaceNavigationRequest(navigation);
    if (!request.isCurrent()) return;
    if (request.historyMode === "push") saveCurrentWorkspaceHistoryViewport();
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    acknowledgeWorkspaceNavigation(
      { kind: "trash", tombstoneId },
      { updateTabLocation: request.historyMode === "push" },
    );
    await closeAssetPreview(false, request.historyMode === "push");
    if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
    if (showTrash && !request.deferReveal) {
      managedImportTargetFolderIdRef.current = undefined;
      setTrashBrowseTombstoneId(tombstoneId);
      clearAssetSelection();
      recordNavigation({ kind: "trash", tombstoneId }, request);
      if (!request.deferReveal) finishWorkspaceNavigation(request);
      return;
    }
    let commitPreparedContent: (() => void) | undefined;
    try {
      managedImportTargetFolderIdRef.current = undefined;
      await loadContent({ ...library, libraryId: targetLibraryId }, "all", {
        trashMode: true,
        showIgnored: request.browseState?.showIgnoredItems ?? showIgnoredItems,
        // Trash browse renders folder tombstone cards from the sidebar query;
        // unlike ordinary folder navigation, this transition must refresh
        // that list after a destructive mutation.
        refreshSidebar: true,
        discovery: queryDefinitionForNavigationRequest(request),
        navigationIsCurrent: request.isCurrent,
        deferCommit: true,
        onPrepared: (commit) => {
          commitPreparedContent = commit;
        },
      });
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      if (!commitPreparedContent) {
        setWorkspaceNavigationPending(false);
        return;
      }
      resetBrowsePaginationPreservingVisibleLayout();
      commitPreparedContent();
      applyWorkspaceTabBrowseStateForNavigation(request);
      setShowTrash(true);
      setTrashBrowseTombstoneId(tombstoneId);
      setShowTagManagement(false);
      setActivePluginSidebarViewId(null);
      setActiveTagId(null);
      setActiveCollectionId(null);
      setActiveSmartCollectionId(null);
      resetDiscoveryIfNavigationReplacesLive(request);
      clearAssetSelection();
      setAssetScope("all");
      api?.setActiveContext(targetLibraryId);
      setUiState("ready");
      recordNavigation({ kind: "trash", tombstoneId }, request);
      if (!request.deferReveal) finishWorkspaceNavigation(request);
    } catch (caught) {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.readTrashFailed"), locale));
        setWorkspaceNavigationPending(false);
        setUiState("ready");
      }
    }
  }

  async function enterTagManagement(navigation?: WorkspaceNavigationRequest) {
    if (!library) return;
    const request = createWorkspaceNavigationRequest(navigation);
    if (!request.isCurrent()) return;
    if (request.historyMode === "push") saveCurrentWorkspaceHistoryViewport();
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    try {
      await closeAssetPreview(false, request.historyMode === "push");
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      if (!api) {
        setWorkspaceNavigationPending(false);
        return;
      }
      const tagResult = await api.listTags({ libraryId: targetLibraryId });
      if (!tagResult.ok) throw new LibraryOperationError(tagResult.error);
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      managedImportTargetFolderIdRef.current = undefined;
      closeContextMenu();
      setTags(tagResult.value);
      applyWorkspaceTabBrowseStateForNavigation(request);
      if (request.historyMode === "none") {
        const restored =
          navHistoryRef.current.currentTagManagementState ??
          DEFAULT_TAG_MANAGEMENT_VIEW_STATE;
        tagManagementViewStateRef.current = restored;
        setTagManagementInitialState(restored);
        setTagManagementSessionKey((k) => k + 1);
      } else if (
        !(
          showTagManagement &&
          navHistoryRef.current.current.kind === "tag-management"
        )
      ) {
        tagManagementViewStateRef.current = DEFAULT_TAG_MANAGEMENT_VIEW_STATE;
        setTagManagementInitialState(DEFAULT_TAG_MANAGEMENT_VIEW_STATE);
        setTagManagementSessionKey((k) => k + 1);
      }
      setShowTagManagement(true);
      setActivePluginSidebarViewId(null);
      setShowTrash(false);
      setActiveTagId(null);
      setActiveCollectionId(null);
      setActiveSmartCollectionId(null);
      setAssetScope("all");
      clearAssetSelection();
      resetDiscoveryIfNavigationReplacesLive(request);
      api.setActiveContext(targetLibraryId);
      setUiState("ready");
      recordNavigation({ kind: "tag-management" }, request);
      if (!request.deferReveal) finishWorkspaceNavigation(request);
    } catch (caught) {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.readTagAssetsFailed"), locale));
        if (request.deferReveal) setWorkspaceNavigationPending(false);
      }
    } finally {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function enterPluginSidebarView(
    viewId: string,
    navigation?: WorkspaceNavigationRequest,
  ) {
    if (!library) return;
    const request = createWorkspaceNavigationRequest(navigation);
    if (!request.isCurrent()) return;
    if (request.historyMode === "push") saveCurrentWorkspaceHistoryViewport();
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    await closeAssetPreview(false, request.historyMode === "push");
    if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
    managedImportTargetFolderIdRef.current = undefined;
    closeContextMenu();
    applyWorkspaceTabBrowseStateForNavigation(request);
    setShowTrash(false);
    setShowTagManagement(false);
    setActivePluginSidebarViewId(viewId);
    setAssetScope("all");
    clearAssetSelection();
    setActiveTagId(null);
    setActiveCollectionId(null);
    setActiveSmartCollectionId(null);
    resetDiscoveryIfNavigationReplacesLive(request);
    api?.setActiveContext(targetLibraryId);
    recordNavigation({ kind: "plugin-sidebar", viewId }, request);
    if (!request.deferReveal) finishWorkspaceNavigation(request);
  }

  useDesktopWorkspaceControl(shellApi, {
    libraryId: library?.libraryId ?? null,
    openPluginSidebarView: (contributionId) => enterPluginSidebarView(contributionId),
    setLeftSidebarOpen: setLeftOpen,
    setRightInspectorOpen: setRightOpen,
    openAppSettings: () => {
      if (!isPrimaryWindowRef.current) return;
      setAppSettingsOpen(true);
    },
    selectTab: (tabId) => selectWorkspaceTab(tabId),
    addTab: (initialLocation) => addWorkspaceTab(initialLocation),
    navigateToScope: async (scope) => {
      if (scope === null) {
        await chooseFolder("all");
        return;
      }
      switch (scope.kind) {
        case "folder":
          if (scope.folderId === null) {
            await chooseFolder("all");
          } else {
            await chooseFolder(
              isLibraryRootFolderId(scope.folderId) ? "root" : scope.folderId,
            );
            folderRecursiveRef.current = scope.recursive;
            setFolderRecursive(scope.recursive);
          }
          return;
        case "collection":
          await chooseCollection(scope.collectionId, scope.recursive);
          return;
        case "smart_collection":
          await chooseSmartCollection(scope.collectionId);
          return;
        case "trash":
          await enterTrashAt(null);
          return;
      }
    },
    applySearchText: (nextSearchText) => {
      setSearchValue(nextSearchText);
    },
    applyFilters: (nextFilters) => {
      applyFilterClausesToCallbacks(nextFilters, {
        clearAllFilters: clearDiscoveryFiltersOnly,
        setFormatFilter: (val, exclude) => {
          setFormatFilter(val);
          setExcludeFormatFilter(exclude);
        },
        setColorFilter: (val, exclude, similarity) => {
          setColorFilter(val);
          setExcludeColorFilter(exclude);
          if (similarity !== undefined) setColorSimilarity(similarity);
        },
        setTagFilter: (val, exclude, includeAi) => {
          setTagFilterMode("selection");
          if (exclude) {
            setExcludeTagFilter(true);
            setExcludedTagFilter(val);
          } else {
            setTagFilter(val);
          }
          if (includeAi !== undefined) setIncludeAiTagFilter(includeAi);
        },
        setTagExpression: (exprSource, includeAi) => {
          setTagFilterMode("expression");
          setTagFilterExpression(exprSource);
          setTagFilterLastValidExpression(exprSource);
          if (includeAi !== undefined) setIncludeAiTagFilter(includeAi);
        },
        setRatingFilter: (val, exclude, includeAi) => {
          setRatingFilter(val);
          setExcludeRatingFilter(exclude);
          if (includeAi !== undefined) setIncludeAiRatingFilter(includeAi);
        },
        setFavoriteFilter,
        setSourceUrlFilter,
        setAvailabilityFilter: (val, exclude) => {
          setAvailabilityFilter(val);
          setExcludeAvailabilityFilter(exclude);
        },
      });
    },
    applySort: (nextSort) => {
      if (!nextSort) return;
      if (searchValue.trim()) {
        setSearchSortField(nextSort.field);
        setSearchSortOrder(nextSort.order);
      } else {
        setSortField(nextSort.field);
        setSortOrder(nextSort.order);
      }
    },
    setSelection: ({ assetIds: nextAssetIds, folderIds: nextFolderIds, scrollIntoView }) => {
      setSelectedAssetIds([...nextAssetIds]);
      setSelectedAssetId(nextAssetIds[0]);
      if (nextFolderIds !== undefined) {
        setSelectedFolderIds([...nextFolderIds]);
      }
      if (scrollIntoView && nextAssetIds.length > 0) {
        const matched = findFirstVisibleAssetForScroll(nextAssetIds, visibleAssets);
        const targetId = matched?.assetId ?? nextAssetIds[0];
        if (targetId) {
          window.requestAnimationFrame(() => {
            workspaceCanvasRef.current
              ?.querySelector<HTMLElement>(`[data-asset-id="${CSS.escape(targetId)}"]`)
              ?.scrollIntoView({ block: "nearest", inline: "nearest" });
          });
        }
      }
    },
  });

  async function handleCreateTagInManagement(name: string): Promise<boolean> {
    if (!api || !library) return false;
    const view = ensureLibraryView(library.libraryId);
    if (!view) return false;
    try {
      const result = await api.createTag({
        libraryId: library.libraryId,
        name,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const tagResult = await api.listTags({ libraryId: library.libraryId });
      if (!tagResult.ok) throw new LibraryOperationError(tagResult.error);
      if (!isCurrentLibraryView(view)) return false;
      setTags(tagResult.value);
      setNotice(t("toast.tagCreated", { name }), result.value.historyEntryId);
      return true;
    } catch (caught) {
      setError(toMessage(caught, t("toast.createTagFailed"), locale));
      return false;
    }
  }

  async function handleRenameTagInManagement(
    tagId: string,
    name: string,
    moves?: TagBranchMove[],
  ): Promise<boolean> {
    if (!api || !library) return false;
    const view = ensureLibraryView(library.libraryId);
    if (!view) return false;
    try {
      const original = tags.find(tag => tag.tagId === tagId);
      if (!original) return false;
      const branches = moves ?? [{ from: original.name, to: name }];
      const result = await api.renameTag({
        branches,
        libraryId: library.libraryId,
        tagId,
        name,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const tagResult = await api.listTags({ libraryId: library.libraryId });
      if (!tagResult.ok) throw new LibraryOperationError(tagResult.error);
      if (!isCurrentLibraryView(view)) return false;
      setTags(tagResult.value);
      const names = new Map(tagResult.value.map(tag => [tag.tagId, tag.name]));
      const rename = (metadata: AssetMetadataResult) => ({ ...metadata,
        tags: metadata.tags.map(tag => names.has(tag.id) ? { ...tag, name: names.get(tag.id)! } : tag),
      });
      for (const [id, metadata] of metadataByAssetRef.current) {
        metadataByAssetRef.current.set(id, rename(metadata));
      }
      setAssetMetadata(current => current ? rename(current) : current);
      if (selectedAssetIds.length >= 2) rebuildAndApplyMultiEdit(selectedAssetIds);
      const scope = activeTagId && resolveTagScope(tags, activeTagId);
      if (scope) {
        const nextName = movedTagPath(scope.name, branches);
        const recursive = activeTagId === tagBranchKey(scope.name);
        const nextId = recursive ? tagBranchKey(nextName) : scope.tagId;
        if (!resolveTagScope(tagResult.value, nextId)) {
          const state = captureWorkspaceTabBrowseState();
          await chooseFolder("all", { navigation: {
            ...beginWorkspaceNavigationRequest("push"),
            browseState: { ...state, folderRecursive: false, filters: {
              ...state.filters, tagFilter: "", tagFilterExpression: "", tagFilterLastValidExpression: "",
              excludeTagFilter: false, excludedTagFilter: "",
            } },
          } });
        }
        else if (nextName !== scope.name || (recursive && branches.some(({ from, to }) =>
          inTagBranch(from, scope.name) || inTagBranch(to, scope.name)))) {
          await chooseTag(nextId, undefined, tagResult.value);
        }
      }
      setNotice(moves ? t("tagMgmt.moved") : t("toast.tagRenamed", { name }), result.value.historyEntryId);
      return true;
    } catch (caught) {
      setError(tagRenameError(caught, locale));
      return false;
    }
  }

  async function handleDeleteTagsInManagement(
    tagIds: string[],
  ): Promise<boolean> {
    if (!api || !library || tagIds.length === 0) return false;
    const view = ensureLibraryView(library.libraryId);
    if (!view) return false;
    try {
      const result =
        tagIds.length === 1
          ? await api.deleteTag({
              libraryId: library.libraryId,
              tagId: tagIds[0]!,
            })
          : await api.deleteTags({ libraryId: library.libraryId, tagIds });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const tagResult = await api.listTags({ libraryId: library.libraryId });
      if (!tagResult.ok) throw new LibraryOperationError(tagResult.error);
      if (!isCurrentLibraryView(view)) return false;
      setTags(tagResult.value);
      const deleted = new Set(tagIds);
      const prune = (metadata: AssetMetadataResult) => metadata.tags.some(tag => deleted.has(tag.id))
        ? { ...metadata, tags: metadata.tags.filter(tag => !deleted.has(tag.id)) }
        : metadata;
      for (const [id, metadata] of metadataByAssetRef.current) metadataByAssetRef.current.set(id, prune(metadata));
      setAssetMetadata(current => current ? prune(current) : current);
      if (selectedAssetIds.length >= 2) rebuildAndApplyMultiEdit(selectedAssetIds);
      setNotice(
        tagIds.length === 1
          ? t("toast.tagDeleted")
          : t("toast.tagsDeleted", { count: tagIds.length }),
        result.value.historyEntryId,
      );
      return true;
    } catch (caught) {
      setError(toMessage(caught, t("toast.deleteTagFailed"), locale));
      return false;
    }
  }

  async function handleMergeTagsInManagement(
    tagIds: string[],
    name: string,
  ): Promise<boolean> {
    if (!api || !library || tagIds.length < 2 || !name.trim()) return false;
    try {
      const result = await api.mergeTags({
        libraryId: library.libraryId,
        sourceTagIds: tagIds,
        name: name.trim(),
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const tagResult = await api.listTags({ libraryId: library.libraryId });
      if (!tagResult.ok) throw new LibraryOperationError(tagResult.error);
      setTags(tagResult.value);
      setNotice(t("toast.tagMerged", { name: name.trim() }), result.value.historyEntryId);
      return true;
    } catch (caught) {
      setError(toMessage(caught, t("toast.mergeTagsFailed"), locale));
      return false;
    }
  }

  // Serpent-eaxs: tag-management AND/OR jump — leave management, scope to all
  // assets and apply the selected tag names as one OR clause (any) or one
  // clause per tag (all).
  async function handleSearchTagsFromManagement(
    tagNames: string[],
    match: "all" | "any",
  ) {
    if (!api || !library || tagNames.length === 0) return;
    const request = beginWorkspaceNavigationRequest("push");
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    managedImportTargetFolderIdRef.current = undefined;
    saveCurrentWorkspaceHistoryViewport();
    await closeAssetPreview(false);
    if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
    const joined = tagNames.join(", ");
    try {
      const definition = currentQueryDefinition({
        tagFilter: joined,
        tagFilterMatch: match,
        excludeTagFilter: false,
        excludedTagFilter: "",
      });
      const includeIgnored =
        request.browseState?.showIgnoredItems ?? showIgnoredItems;
      const result = await api.openBrowseSession({
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        filters: definition.filters,
        sort: definition.sort,
        // Serpent-87pd: first window only; scrollbar jumps fetch other offsets.
        limit: BROWSE_PAGE_SIZE,
        showIgnored: includeIgnored,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      closeContextMenu();
      resetBrowsePaginationPreservingVisibleLayout();
      skipDiscoveryReloadSignatureRef.current = JSON.stringify(definition);
      setShowTrash(false);
      setShowTagManagement(false);
      setActivePluginSidebarViewId(null);
      setActiveTagId(null);
      setActiveCollectionId(null);
      setActiveSmartCollectionId(null);
      setAssetScope("all");
      clearAssetSelection();
      setTagFilter(joined);
      setExcludeTagFilter(false);
      setExcludedTagFilter("");
      setTagFilterMatch(match);
      setSearchOffset(0);
      api.setActiveContext(targetLibraryId);
      applySearchResult(result.value);
      registerBrowseSearchPage(beginBrowsePageClearingSimilar, {
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        filters: definition.filters,
        sort: definition.sort,
        scope: null,
        showIgnored: includeIgnored,
        target: "assets",
        items: result.value.items,
        total: result.value.total,
        offset: result.value.offset,
        sessionId: result.value.sessionId,
        snippets: result.value.snippets,
      });
      recordNavigation({ kind: "all" }, request);
      finishWorkspaceNavigation(request);
    } catch (caught) {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.readTagAssetsFailed"), locale));
        setWorkspaceNavigationPending(false);
      }
    } finally {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function chooseTag(
    tagId: string,
    navigation?: WorkspaceNavigationRequest,
    availableTags = tags,
  ) {
    if (!api || !library) return;
    const request = createWorkspaceNavigationRequest(navigation);
    if (!request.isCurrent()) return;
    if (request.historyMode === "push") saveCurrentWorkspaceHistoryViewport();
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const tag = resolveTagScope(availableTags, tagId);
    if (!tag) {
      setWorkspaceNavigationPending(false);
      return;
    }
    acknowledgeWorkspaceNavigation(
      { kind: "tag", tagId },
      { updateTabLocation: request.historyMode === "push" },
    );
    await closeAssetPreview(false, request.historyMode === "push");
    if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
    try {
      const tagExpression = JSON.stringify(tag.name);
      const definition: SearchDefinition = request.browseState
        ? queryDefinitionForWorkspaceBrowseState(request.browseState, tagId)
        : tagBrowseDefinition(tag.name, currentQueryDefinition(), tagId);
      const includeIgnored =
        request.browseState?.showIgnoredItems ?? showIgnoredItems;
      const result = await api.openBrowseSession({
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        filters: definition.filters,
        sort: definition.sort,
        // Serpent-87pd: first window only; scrollbar jumps fetch other offsets.
        limit: BROWSE_PAGE_SIZE,
        showIgnored: includeIgnored,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      managedImportTargetFolderIdRef.current = undefined;
      closeContextMenu();
      resetBrowsePaginationPreservingVisibleLayout();
      if (!request.browseState) {
        skipDiscoveryReloadSignatureRef.current = JSON.stringify(definition);
      }
      applyWorkspaceTabBrowseStateForNavigation(request);
      setShowTrash(false);
      setShowTagManagement(false);
      setActivePluginSidebarViewId(null);
      setActiveTagId(tagId);
      setActiveCollectionId(null);
      setActiveSmartCollectionId(null);
      setAssetScope("all");
      clearAssetSelection();
      if (!request.browseState) {
        clearDiscoveryControls();
        setTagFilterExpression(tagExpression);
        setTagFilterLastValidExpression(tagExpression);
        setTagFilterMode("expression");
        setTagFilter(tag.name);
        setExcludeTagFilter(false);
        setExcludedTagFilter("");
        setTagFilterMatch("any");
      }
      setSearchOffset(0);
      api.setActiveContext(targetLibraryId);
      applySearchResult(result.value);
      registerBrowseSearchPage(beginBrowsePageClearingSimilar, {
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        filters: definition.filters,
        sort: definition.sort,
        scope: null,
        showIgnored: includeIgnored,
        target: "assets",
        items: result.value.items,
        total: result.value.total,
        offset: result.value.offset,
        sessionId: result.value.sessionId,
        snippets: result.value.snippets,
      });
      setUiState("ready");
      recordNavigation({ kind: "tag", tagId }, request);
      if (!request.deferReveal) finishWorkspaceNavigation(request);
    } catch (caught) {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.readTagAssetsFailed"), locale));
        setWorkspaceNavigationPending(false);
        setUiState("ready");
      }
    }
  }

  async function assignAssetToTag(assetId: string, tagId: string) {
    if (!api || !library) return;
    try {
      const result = await api.assignTags({
        libraryId: library.libraryId,
        assetIds: [assetId],
        tagIds: [tagId],
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      await refreshTagAndMetadataState(assetId);
      const tagName = tags.find((tag) => tag.tagId === tagId)?.name;
      if (tagName) {
        syncBrowseFilterMembershipRef.current({
          kind: "tags",
          assetIds: [assetId],
          addedTagNames: [tagName],
          removedTagNames: [],
        });
      }
      setNotice(t("toast.tagAdded"), result.value.historyEntryId);
    } catch (caught) {
      setError(toMessage(caught, t("toast.addTagFailed"), locale));
    }
  }

  async function handleRemoveTagFromAsset(tagId: string) {
    if (!api || !library || !selectedAssetId) return false;
    const targetAssetId = selectedAssetId;
    try {
      const result = await api.removeTags({
        libraryId: library.libraryId,
        assetIds: [targetAssetId],
        tagIds: [tagId],
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      await refreshTagAndMetadataState(targetAssetId);
      const tagName = tags.find((tag) => tag.tagId === tagId)?.name;
      if (tagName) {
        syncBrowseFilterMembershipRef.current({
          kind: "tags",
          assetIds: [targetAssetId],
          addedTagNames: [],
          removedTagNames: [tagName],
        });
      }
      setNotice(t("toast.tagRemoved"), result.value.historyEntryId);
      return true;
    } catch (caught) {
      setError(toMessage(caught, t("toast.removeTagFailed"), locale));
      return false;
    }
  }

  async function handleCreateAndAssignTag(tagName: string) {
    if (!api || !library || !selectedAssetId || !tagName.trim()) return;
    const targetAssetId = selectedAssetId;
    try {
      const assignResult = await api.assignTags({
        libraryId: library.libraryId,
        assetIds: [targetAssetId],
        tagIds: [], tagNames: [tagName.trim()],
      });
      if (!assignResult.ok) throw new LibraryOperationError(assignResult.error);
      await refreshTagAndMetadataState(targetAssetId);
      syncBrowseFilterMembershipRef.current({
        kind: "tags",
        assetIds: [targetAssetId],
        addedTagNames: [tagName.trim()],
        removedTagNames: [],
      });
      setNotice(
        t("toast.tagCreatedAssigned", { name: tagName.trim() }),
        assignResult.value.historyEntryId,
      );
    } catch (caught) {
      setError(toMessage(caught, t("toast.createTagFailed"), locale));
    }
  }

  // REQ-MENU-007: multi-selection path — create the tag once, then assign it
  // to the whole selection via the shared batch helper (which reports its own
  // "已为 N 项资产添加标签。" notice or a batch error).
  async function handleCreateAndAssignTagToSelection(
    tagName: string,
    assetIds: string[],
  ) {
    if (!api || !library || assetIds.length === 0 || !tagName.trim()) return;
    await batchAssignTagNamesToSelection([tagName], assetIds);
  }

  async function refreshTagAndMetadataState(assetId: string) {
    if (!api || !library) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const [tagResult, metadataResult] = await Promise.all([
      api.listTags({ libraryId: targetLibraryId }),
      api.getAssetMetadata({ libraryId: targetLibraryId, assetId }),
    ]);
    if (!isCurrentLibraryView(viewSession)) return;
    if (!tagResult.ok) throw new LibraryOperationError(tagResult.error);
    if (!metadataResult.ok) throw new LibraryOperationError(metadataResult.error);
    setTags(tagResult.value);
    // Keep cache and Inspector editor fields coherent. Updating only
    // `assetMetadata` leaves editRating/editFavorite stale, which made a
    // completed script look as though its metadata write had not applied.
    applyLoadedMetadata(assetId, metadataResult.value);
  }

  // REQ-MENU-007: Inspector tag operations apply to the whole multi-selection.
  // The shared batch helpers only refresh the tag list, so after a batch op
  // also refresh the primary asset's metadata to keep the Inspector's tag
  // chips in sync (single-asset handlers already do this themselves).
  async function refreshInspectorTagStateAfterBatch() {
    const ids =
      selectedAssetIds.length >= 2
        ? [...new Set(selectedAssetIds)]
        : selectedAssetId
          ? [selectedAssetId]
          : [];
    if (ids.length === 0) return;
    try {
      for (const assetId of ids) {
        await refreshTagAndMetadataState(assetId);
      }
      if (ids.length >= 2) {
        rebuildAndApplyMultiEdit(ids);
      }
    } catch (caught) {
      setError(toMessage(caught, t("toast.tagUpdatedRefreshFailed"), locale));
    }
  }

  async function handleInspectorAssignTag(tagId: string) {
    const target = resolveInspectorTagTarget(selectedAssetIds, selectedAssetId);
    if (!target) return;
    if (target.kind === "single") {
      await assignAssetToTag(target.assetId, tagId);
      return;
    }
    await batchAssignTagToSelection(tagId, target.assetIds);
    await refreshInspectorTagStateAfterBatch();
  }

  async function handleInspectorRemoveTag(tagId: string) {
    const target = resolveInspectorTagTarget(selectedAssetIds, selectedAssetId);
    if (!target) return false;
    if (target.kind === "single") return handleRemoveTagFromAsset(tagId);
    const ok = await batchRemoveTagFromSelection(tagId, target.assetIds);
    await refreshInspectorTagStateAfterBatch();
    return ok;
  }

  async function handleInspectorCreateAndAssignTag(tagName: string) {
    const target = resolveInspectorTagTarget(selectedAssetIds, selectedAssetId);
    if (!target) return;
    if (target.kind === "single") {
      await handleCreateAndAssignTag(tagName);
      return;
    }
    await handleCreateAndAssignTagToSelection(tagName, target.assetIds);
    await refreshInspectorTagStateAfterBatch();
  }

  async function handleInspectorApplyTagNames(tagNames: string[]) {
    if (!api || !library || tagNames.length === 0) return false;
    const target = resolveInspectorTagTarget(selectedAssetIds, selectedAssetId);
    if (!target) return false;
    const assetIds = target.kind === "single" ? [target.assetId] : target.assetIds;
    try {
      const createdName = tagNames.length === 1 && !tags.some(tag =>
        tag.name.toLocaleLowerCase() === tagNames[0]!.toLocaleLowerCase()) ? tagNames[0] : undefined;
      const assignResult = await api.assignTags({
        libraryId: library.libraryId, assetIds, tagIds: [], tagNames,
      });
      if (!assignResult.ok) throw new LibraryOperationError(assignResult.error);
      if (target.kind === "single") {
        await refreshTagAndMetadataState(target.assetId);
      } else {
        await refreshInspectorTagStateAfterBatch();
      }
      const notice = target.kind === "batch"
        ? formatBatchTagNotice(
            "assign",
            assetIds.length - assignResult.value.skipped.length,
            assignResult.value.skipped,
            locale,
          )
        : tagNames.length > 1
          ? t("toast.tagsAppliedCount", { count: tagNames.length })
          : createdName
            ? t("toast.tagCreatedAssigned", { name: createdName })
            : t("toast.tagAdded");
      setNotice(notice, assignResult.value.historyEntryId);
      return true;
    } catch (caught) {
      setError(toMessage(caught, t("toast.addTagFailed"), locale));
      return false;
    }
  }

  // --- Collection CRUD ---

  async function createCollection() {
    if (!api || !library) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const name = collectionInputValue.trim();
    if (!name) {
      setShowCollectionInput(false);
      setCollectionInputValue("");
      setNewCollectionParentId(null);
      return;
    }
    setUiState("loading");
    try {
      const result = await api.createCollection({
        libraryId: targetLibraryId,
        parentId: newCollectionParentId ?? undefined,
        name,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setShowCollectionInput(false);
      setCollectionInputValue("");
      setNewCollectionParentId(null);
      const collectionResult = await api.listCollections({
        libraryId: targetLibraryId,
      });
      if (!collectionResult.ok) {
        throw new LibraryOperationError(collectionResult.error);
      }
      if (!isCurrentLibraryView(viewSession)) return;
      setCollections(collectionResult.value);
      // Creation should land in the new collection immediately, matching
      // folder and smart-collection creation instead of leaving the user in
      // the previous browse scope.
      await chooseCollection(result.value.collectionId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toOrganizationMessage(caught, "collection", "create", locale));
      }
    } finally {
      if (isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function deleteCollection(collectionId: string) {
    if (!api || !library) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const deletedCollectionIds = new Set([collectionId]);
    let foundDescendant = true;
    while (foundDescendant) {
      foundDescendant = false;
      for (const collection of collections) {
        if (
          collection.parentId &&
          deletedCollectionIds.has(collection.parentId) &&
          !deletedCollectionIds.has(collection.collectionId)
        ) {
          deletedCollectionIds.add(collection.collectionId);
          foundDescendant = true;
        }
      }
    }
    setUiState("loading");
    try {
      const result = await api.deleteCollection({
        libraryId: targetLibraryId,
        collectionId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      if (activeCollectionId && deletedCollectionIds.has(activeCollectionId)) {
        await closeAssetPreview(false);
        setActiveCollectionId(null);
        await loadContent(library, assetScope);
      } else {
        const colResult = await api.listCollections({
          libraryId: targetLibraryId,
        });
        if (!colResult.ok) throw new LibraryOperationError(colResult.error);
        if (!isCurrentLibraryView(viewSession)) return;
        setCollections(colResult.value);
      }
      if (!isCurrentLibraryView(viewSession)) return;
      setError(null);
      const deletedName = collections.find((c) => c.collectionId === collectionId)?.name;
      setNotice(
        deletedName
          ? t("toast.collectionDeletedNamed", { name: deletedName })
          : t("toast.collectionDeleted"),
        result.value.historyEntryId,
      );
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toOrganizationMessage(caught, "collection", "delete", locale));
      }
    } finally {
      if (isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function batchDeleteCollections(collectionIds: string[]) {
    if (!api || !library || collectionIds.length === 0) return;
    const uniqueIds = [...new Set(collectionIds)];
    const confirmed = await requestConfirmation(
      t("command.collection.batchDeleteConfirm", { count: uniqueIds.length }),
    );
    if (!confirmed) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    setUiState("loading");
    const historyIds: string[] = [];
    let deletedCount = 0;
    try {
      for (const id of uniqueIds) {
        const result = await api.deleteCollection({
          libraryId: targetLibraryId,
          collectionId: id,
        });
        if (result.ok) {
          deletedCount += 1;
          if (result.value.historyEntryId) {
            historyIds.push(result.value.historyEntryId);
          }
        }
      }
      if (!isCurrentLibraryView(viewSession)) return;
      if (activeCollectionId && uniqueIds.includes(activeCollectionId)) {
        await closeAssetPreview(false);
        setActiveCollectionId(null);
        await loadContent(library, assetScope);
      } else {
        const colResult = await api.listCollections({ libraryId: targetLibraryId });
        if (colResult.ok && isCurrentLibraryView(viewSession)) {
          setCollections(colResult.value);
        }
      }
      if (deletedCount > 0) {
        setNotice(t("toast.collectionsBatchDeleted", { count: deletedCount }), {
          onUndo: historyIds.length > 0
            ? () => {
                void (async () => {
                  for (const hId of [...historyIds].reverse()) {
                    await undoLastFileOp(hId);
                  }
                })();
              }
            : undefined,
        });
      }
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toOrganizationMessage(caught, "collection", "delete", locale));
      }
    } finally {
      if (isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function renameCollection() {
    if (
      !api ||
      !library ||
      !renameTarget ||
      renameTarget.kind !== "collection" ||
      !renameTarget.name.trim()
    )
      return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    setUiState("loading");
    try {
      const result = await api.updateCollection({
        libraryId: targetLibraryId,
        collectionId: renameTarget.id,
        name: renameTarget.name.trim(),
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setCollections((current) =>
        current.map((collection) =>
          collection.collectionId === result.value.collectionId
            ? result.value
            : collection,
        ),
      );
      setRenameTarget(null);
      setError(null);
      setNotice(t("toast.collectionRenamed"), result.value.historyEntryId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toOrganizationMessage(caught, "collection", "rename", locale));
      }
    } finally {
      if (isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function saveCollectionDetails() {
    if (!api || !library || !collectionEditor) return;
    const existing = collections.find(
      (collection) => collection.collectionId === collectionEditor.collectionId,
    );
    if (!existing) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    setUiState("loading");
    try {
      const result = await api.updateCollection({
        libraryId: targetLibraryId,
        collectionId: collectionEditor.collectionId,
        ...(collectionEditor.description.trim() !== (existing.description ?? "")
          ? { description: collectionEditor.description.trim() || null }
          : {}),
        ...(collectionEditor.coverAssetId !== (existing.coverAssetId ?? "")
          ? { coverAssetId: collectionEditor.coverAssetId || null }
          : {}),
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setCollections((current) =>
        current.map((collection) =>
          collection.collectionId === result.value.collectionId
            ? result.value
            : collection,
        ),
      );
      setCollectionEditor(null);
      setNotice(t("toast.collectionDetailsUpdated"), result.value.historyEntryId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toOrganizationMessage(caught, "collection", "rename", locale));
      }
    } finally {
      if (isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function moveCollectionToRoot(
    collectionId: string,
    options?: { blockingUi?: boolean },
  ) {
    if (!api || !library) return;
    const source = collections.find(
      (collection) => collection.collectionId === collectionId,
    );
    if (!source || source.parentId === null) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const blockingUi = options?.blockingUi ?? true;
    setDraggedCollectionId(null);
    if (blockingUi) setUiState("loading");
    try {
      const moved = await api.updateCollection({
        libraryId: targetLibraryId,
        collectionId,
        parentId: null,
        position: (collectionTree.get(null) ?? []).length,
      });
      if (!moved.ok) throw new LibraryOperationError(moved.error);
      if (!isCurrentLibraryView(viewSession)) return;
      const result = await api.listCollections({
        libraryId: targetLibraryId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setCollections(result.value);
      setNotice(t("toast.collectionOrderUpdated"), moved.value.historyEntryId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.collectionReorderFailed"), locale));
      }
    } finally {
      if (blockingUi && isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function nestCollectionUnder(
    sourceId: string,
    targetId: string,
    options?: { blockingUi?: boolean },
  ) {
    if (!api || !library || sourceId === targetId) return;
    const source = collections.find(
      (collection) => collection.collectionId === sourceId,
    );
    const target = collections.find(
      (collection) => collection.collectionId === targetId,
    );
    if (!source || !target || source.parentId === targetId) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const blockingUi = options?.blockingUi ?? true;
    setDraggedCollectionId(null);
    if (blockingUi) setUiState("loading");
    try {
      const moved = await api.updateCollection({
        libraryId: targetLibraryId,
        collectionId: sourceId,
        parentId: targetId,
        position: (collectionTree.get(targetId) ?? []).length,
      });
      if (!moved.ok) throw new LibraryOperationError(moved.error);
      if (!isCurrentLibraryView(viewSession)) return;
      const result = await api.listCollections({
        libraryId: targetLibraryId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setCollections(result.value);
      setNotice(t("toast.collectionNested", { name: target.name }), moved.value.historyEntryId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.collectionNestFailed"), locale));
      }
    } finally {
      if (blockingUi && isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function reorderCollectionMember(sourceId: string, targetId: string) {
    if (!api || !library || !activeCollectionId || sourceId === targetId)
      return;
    const targetLibraryId = library.libraryId;
    const targetCollectionId = activeCollectionId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    setDraggedMemberId(null);
    setUiState("loading");
    try {
      const members = await api.listCollectionAssets({
        libraryId: targetLibraryId,
        collectionId: targetCollectionId,
        recursive: false,
      });
      if (!members.ok) throw new LibraryOperationError(members.error);
      if (!isCurrentLibraryView(viewSession)) return;
      const orderedIds = members.value.map((asset) => asset.assetId);
      const sourceIndex = orderedIds.indexOf(sourceId);
      const targetIndex = orderedIds.indexOf(targetId);
      if (sourceIndex < 0 || targetIndex < 0)
        throw new Error(t("toast.collectionMemberDirectOnly"));
      const [moved] = orderedIds.splice(sourceIndex, 1);
      if (!moved) return;
      orderedIds.splice(targetIndex, 0, moved);
      const result = await api.reorderCollectionAssets({
        libraryId: targetLibraryId,
        collectionId: targetCollectionId,
        orderedAssetIds: orderedIds,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setAssets((current) => {
        const next = [...current];
        const currentSourceIndex = next.findIndex(
          (asset) => asset.assetId === sourceId,
        );
        const currentTargetIndex = next.findIndex(
          (asset) => asset.assetId === targetId,
        );
        if (currentSourceIndex < 0 || currentTargetIndex < 0) return current;
        const [currentMoved] = next.splice(currentSourceIndex, 1);
        if (!currentMoved) return current;
        next.splice(currentTargetIndex, 0, currentMoved);
        return next;
      });
      setNotice(t("toast.collectionMemberOrderUpdated"), result.value.historyEntryId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.collectionMemberReorderFailed"), locale));
      }
    } finally {
      if (isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function chooseCollection(
    collectionId: string,
    recursive = collectionRecursive,
    navigation?: WorkspaceNavigationRequest,
  ) {
    if (!api || !library) return;
    const request = createWorkspaceNavigationRequest(navigation);
    if (!request.isCurrent()) return;
    if (request.historyMode === "push") saveCurrentWorkspaceHistoryViewport();
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    if (request.browseState) {
      recursive = request.browseState.collectionRecursive;
    }
    acknowledgeWorkspaceNavigation(
      {
        kind: "collection",
        collectionId,
        recursive,
      },
      { updateTabLocation: request.historyMode === "push" },
    );
    await closeAssetPreview(false, request.historyMode === "push");
    if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
    try {
      const definition = queryDefinitionForNavigationRequest(request);
      const includeIgnored =
        request.browseState?.showIgnoredItems ?? showIgnoredItems;
      const result = await api.openBrowseSession({
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        ...(definition.filters ? { filters: definition.filters } : {}),
        scope: {
          kind: "collection",
          collectionId,
          recursive,
        },
        ...(definition.sort ? { sort: definition.sort } : {}),
        // Serpent-87pd: first window only; scrollbar jumps fetch other offsets.
        limit: BROWSE_PAGE_SIZE,
        showIgnored: includeIgnored,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      managedImportTargetFolderIdRef.current = undefined;
      closeContextMenu();
      resetBrowsePaginationPreservingVisibleLayout();
      applyWorkspaceTabBrowseStateForNavigation(request);
      setShowTrash(false);
      setShowTagManagement(false);
      setActivePluginSidebarViewId(null);
      setActiveCollectionId(collectionId);
      setActiveTagId(null);
      setActiveSmartCollectionId(null);
      setAssetScope("all");
      if (request.browseState) {
        collectionRecursiveRef.current = request.browseState.collectionRecursive;
        setCollectionRecursive(request.browseState.collectionRecursive);
      }
      clearAssetSelection();
      resetDiscoveryIfNavigationReplacesLive(request);
      api.setActiveContext(targetLibraryId);
      applySearchResult(result.value);
      registerBrowseSearchPage(beginBrowsePageClearingSimilar, {
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        scope: { kind: "collection", collectionId, recursive },
        sort: definition.sort ?? null,
        filters: definition.filters ?? null,
        showIgnored: includeIgnored,
        target: "assets",
        items: result.value.items,
        total: result.value.total,
        offset: result.value.offset,
        sessionId: result.value.sessionId,
        snippets: result.value.snippets,
      });
      recordNavigation({
        kind: "collection",
        collectionId,
        recursive,
      }, request);
      if (!request.deferReveal) finishWorkspaceNavigation(request);
    } catch (caught) {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.readCollectionFailed"), locale));
        setWorkspaceNavigationPending(false);
        setUiState("ready");
      }
    }
  }

  async function addAssetToCollection(assetId: string, collectionId: string) {
    if (!api || !library) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    try {
      const result = await api.addCollectionAssets({
        libraryId: targetLibraryId,
        collectionId,
        assetIds: [assetId],
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      const collectionResult = await api.listCollections({
        libraryId: targetLibraryId,
      });
      if (collectionResult.ok && isCurrentLibraryView(viewSession)) {
        setCollections(collectionResult.value);
      }
      if (!isCurrentLibraryView(viewSession)) return;
      setNotice(t("toast.addedToCollection"), result.value.historyEntryId);
    } catch (caught) {
      setError(toMessage(caught, t("toast.addToCollectionFailed"), locale));
    }
  }

  const loadCollectionMemberships = useCallback(
    async (assetIds: string[]) => {
      if (!api || !library || assetIds.length === 0) return [];
      const targetLibraryId = library.libraryId;
      const viewSession = ensureLibraryView(targetLibraryId);
      if (!viewSession) return [];
      const result = await api.listAssetCollectionMemberships({
        libraryId: targetLibraryId,
        assetIds,
      });
      if (!result.ok || !isCurrentLibraryView(viewSession)) return [];
      return result.value;
    },
    [api, ensureLibraryView, isCurrentLibraryView, library],
  );

  async function removeAssetFromCollection(
    assetId: string,
    collectionId: string,
  ) {
    if (!api || !library) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const targetCollectionId = collectionId;
    setUiState("loading");
    try {
      const directMembers = await api.listCollectionAssets({
        libraryId: targetLibraryId,
        collectionId: targetCollectionId,
        recursive: false,
      });
      if (!directMembers.ok)
        throw new LibraryOperationError(directMembers.error);
      if (!isCurrentLibraryView(viewSession)) return;
      if (!directMembers.value.some((asset) => asset.assetId === assetId)) {
        setError(t("toast.removeFromChildCollection"));
        return;
      }
      const result = await api.removeCollectionAssets({
        libraryId: targetLibraryId,
        collectionId: targetCollectionId,
        assetIds: [assetId],
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      const collectionResult = await api.listCollections({
        libraryId: targetLibraryId,
      });
      if (!collectionResult.ok)
        throw new LibraryOperationError(collectionResult.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setCollections(collectionResult.value);
      // CU-B1: refresh the *current* browse scope — do not force a collection search
      // when the user is still on All assets / a folder (that emptied the grid).
      if (activeCollectionId === targetCollectionId) {
        await chooseCollection(targetCollectionId);
      } else {
        await reloadCurrentContent();
      }
      if (!isCurrentLibraryView(viewSession)) return;
      clearAssetSelection();
      setError(null);
      setNotice(t("toast.removedFromCollection"), result.value.historyEntryId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toOrganizationMessage(caught, "collection", "removeAsset", locale));
      }
    } finally {
      if (isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  function currentQueryDefinition(
    overrides: {
      tagScopeId?: string;
      tagFilter?: string;
      tagFilterMatch?: "any" | "all";
      excludeTagFilter?: boolean;
      excludedTagFilter?: string;
      searchValue?: string | null;
      colorFilter?: string | null;
      excludeColorFilter?: boolean;
      colorSimilarity?: number;
      sortField?: SearchSortField;
      sortOrder?: SortDefinition["order"];
      filtersSnapshot?: QueryFilterSnapshot;
    } = {},
  ): SearchDefinition {
    const filtersState = overrides.filtersSnapshot ?? {
      formatFilter,
      excludeFormatFilter,
      tagFilter,
      tagFilterExpression,
      tagFilterMode,
      tagFilterLastValidExpression,
      excludeTagFilter,
      excludedTagFilter,
      includeAiTagFilter,
      tagFilterMatch,
      ratingFilter,
      excludeRatingFilter,
      includeAiRatingFilter,
      favoriteFilter,
      sourceUrlFilter,
      availabilityFilter,
      excludeAvailabilityFilter,
      widthRange,
      heightRange,
      aspectRatioRange,
      aspectRatioRanges,
      longEdgeRange,
      durationRange,
      dateFilter,
    };
    const filters: FilterClause[] = [];
    const formatTokens = filtersState.formatFilter
      .split(",")
      .map((value) => value.trim().replace(/^\./, ""))
      .filter(Boolean);
    const formatValues = compactFormatFilterTokens(formatTokens);
    const ratings = filtersState.ratingFilter
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^[0-5]$/.test(value));
    const effectiveColorFilter = overrides.colorFilter === undefined
      ? colorFilter
      : overrides.colorFilter ?? "";
    const colors = effectiveColorFilter
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (colors.length > 0)
      filters.push({
        field: "color",
        values: colors,
        exclude: overrides.excludeColorFilter ?? excludeColorFilter,
        similarity: overrides.colorSimilarity ?? colorSimilarity,
      });
    if (formatValues.length > 0)
      filters.push({
        field: "format",
        values: formatValues,
        exclude: filtersState.excludeFormatFilter,
      });
    const scopeId = overrides.tagScopeId ?? activeTagId;
    const exactTag = scopeId ? resolveTagScope(tags, scopeId) : undefined;
    if (exactTag && filtersState.tagFilterMode === "expression"
      && filtersState.tagFilterExpression === JSON.stringify(exactTag.name)) {
      filters.push(tagScopeFilter(exactTag.name, exactTag.tagId, filtersState.includeAiTagFilter));
    } else if (filtersState.tagFilterMode === "expression") {
      const parsedTags = parseSearchExpressionDetailed(filtersState.tagFilterExpression ?? "", "tags");
      if (!parsedTags.ok && filtersState.tagFilterLastValidExpression) {
        const lastValidTags = parseSearchExpressionDetailed(filtersState.tagFilterLastValidExpression, "tags");
        if (lastValidTags.ok && lastValidTags.expression.root) filters.push({
          field: "tag_expression", exclude: false as const,
          expression: lastValidTags.expression,
          expressionSource: filtersState.tagFilterLastValidExpression,
          includeAi: filtersState.includeAiTagFilter,
        });
      }
      if (parsedTags.ok && parsedTags.expression.root) filters.push({
        field: "tag_expression",
        exclude: false as const,
        expression: parsedTags.expression,
        expressionSource: filtersState.tagFilterExpression,
        includeAi: filtersState.includeAiTagFilter,
      });
    } else filters.push(...buildTagFilterClauses(
      resolveTagFilterSets({
        tagFilter: overrides.tagFilter ?? filtersState.tagFilter,
        excludeTagFilter: overrides.excludeTagFilter ?? filtersState.excludeTagFilter,
        excludedTagFilter: overrides.excludedTagFilter ?? filtersState.excludedTagFilter,
      }),
      overrides.tagFilterMatch ?? filtersState.tagFilterMatch,
      filtersState.includeAiTagFilter,
    ));
    if (ratings.length > 0)
      filters.push({
        field: "rating",
        values: ratings,
        exclude: filtersState.excludeRatingFilter,
        includeAi: filtersState.includeAiRatingFilter,
      });
    if (filtersState.favoriteFilter !== "any")
      filters.push({
        field: "favorite",
        values: [],
        exclude: filtersState.favoriteFilter === "no",
      });
    if (filtersState.sourceUrlFilter !== "any")
      filters.push({
        field: "source_url",
        values: [],
        exclude: filtersState.sourceUrlFilter === "no",
      });
    if (filtersState.availabilityFilter !== "any")
      filters.push({
        field: "availability",
        values: [filtersState.availabilityFilter],
        exclude: filtersState.excludeAvailabilityFilter,
      });
    if (filtersState.dateFilter) {
      filters.push({
        field: "asset_date",
        dateField: filtersState.dateFilter.dateField,
        min: filtersState.dateFilter.min,
        maxExclusive: filtersState.dateFilter.maxExclusive,
      });
    }
    const technicalRanges: Array<{
      field: "width" | "height" | "aspect_ratio" | "duration_ms" | "long_edge";
      input: { min: string; max: string; exclude: boolean };
      scale?: number;
      integer?: boolean;
    }> = [
      { field: "width", input: filtersState.widthRange },
      { field: "height", input: filtersState.heightRange },
      { field: "long_edge", input: filtersState.longEdgeRange },
      { field: "duration_ms", input: filtersState.durationRange, scale: 1_000 },
    ];
    const aspectInputs =
      overrides.filtersSnapshot
        ? filtersState.aspectRatioRanges.length > 0
          ? filtersState.aspectRatioRanges
          : (
            filtersState.aspectRatioRange.min || filtersState.aspectRatioRange.max
              ? [{
                min: filtersState.aspectRatioRange.min,
                max: filtersState.aspectRatioRange.max,
              }]
              : []
          )
        : aspectRatioRanges.length > 0
          ? aspectRatioRanges
          : aspectRatioRange.min || aspectRatioRange.max
            ? [{ min: aspectRatioRange.min, max: aspectRatioRange.max }]
            : [];
    const aspectExclude = overrides.filtersSnapshot
      ? filtersState.aspectRatioRange.exclude
      : aspectRatioRange.exclude;
    const aspectParsed = aspectInputs
      .map((input) => parseNumericRange(input.min, input.max, 1, false))
      .filter((range): range is NonNullable<typeof range> => range !== null);
    if (aspectParsed.length > 0) {
      filters.push({
        field: "aspect_ratio",
        ranges: aspectParsed,
        exclude: aspectExclude,
      });
    }
    for (const { field, input, scale = 1, integer = true } of technicalRanges) {
      const range = parseNumericRange(input.min, input.max, scale, integer);
      if (range)
        filters.push({ field, ranges: [range], exclude: input.exclude });
    }
    const requestedSearch = overrides.searchValue === undefined
      ? searchValue
      : overrides.searchValue ?? "";
    const searchParse = parseSearchExpressionDetailed(requestedSearch);
    const searchScopeKey = `${library?.libraryId ?? "no-library"}:${workspaceTabsState.activeTabId}`;
    if (searchParse.ok && overrides.searchValue === undefined) {
      lastValidSearchQueryRef.current = { scope: searchScopeKey, query: { clauses: [], expression: searchParse.expression, expressionSource: requestedSearch } };
    }
    const hasSearch = Boolean(requestedSearch.trim());
    const effectiveSortField: SearchSortField = overrides.sortField
      ?? (hasSearch ? searchSortField : sortField);
    const effectiveSortOrder: SortDefinition["order"] = overrides.sortOrder
      ?? (hasSearch ? searchSortOrder : sortOrder);
    const resolvedSort: SortDefinition | undefined =
      hasSearch && effectiveSortField === "relevance"
        ? undefined
        : effectiveSortField === "relevance"
          ? { field: sortField, order: sortOrder }
          : { field: effectiveSortField, order: effectiveSortOrder };
    return {
      ...(hasSearch
        ? {
            search: searchParse.ok
              ? { clauses: [], expression: searchParse.expression, expressionSource: requestedSearch }
              : lastValidSearchQueryRef.current?.scope === searchScopeKey
                ? lastValidSearchQueryRef.current.query
                : { clauses: [] },
          }
        : {}),
      ...(filters.length > 0 ? { filters } : {}),
      ...(resolvedSort ? { sort: resolvedSort } : {}),
    };
  }

  function queryDefinitionForWorkspaceBrowseState(
    state: WorkspaceTabBrowseState, tagScopeId?: string,
  ): SearchDefinition {
    return currentQueryDefinition({
      tagScopeId,
      searchValue: state.searchValue,
      colorFilter: state.filters.colorFilter,
      excludeColorFilter: state.filters.excludeColorFilter,
      colorSimilarity: state.filters.colorSimilarity,
      ...(state.searchValue.trim()
        ? {}
        : {
            sortField: state.sortField,
            sortOrder: state.sortOrder,
          }),
      filtersSnapshot: {
        formatFilter: state.filters.formatFilter,
        excludeFormatFilter: state.filters.excludeFormatFilter,
        tagFilter: state.filters.tagFilter,
        tagFilterExpression: state.filters.tagFilterExpression,
        tagFilterMode: state.filters.tagFilterMode,
        tagFilterLastValidExpression: state.filters.tagFilterLastValidExpression,
        excludeTagFilter: state.filters.excludeTagFilter,
        excludedTagFilter: state.filters.excludedTagFilter ?? "",
        includeAiTagFilter: state.filters.includeAiTagFilter,
        tagFilterMatch: state.filters.tagFilterMatch,
        ratingFilter: state.filters.ratingFilter,
        excludeRatingFilter: state.filters.excludeRatingFilter,
        includeAiRatingFilter: state.filters.includeAiRatingFilter,
        favoriteFilter: state.filters.favoriteFilter,
        sourceUrlFilter: state.filters.sourceUrlFilter,
        availabilityFilter: state.filters.availabilityFilter,
        excludeAvailabilityFilter: state.filters.excludeAvailabilityFilter,
        widthRange: state.filters.widthRange,
        heightRange: state.filters.heightRange,
        aspectRatioRange: state.filters.aspectRatioRange,
        aspectRatioRanges: state.filters.aspectRatioRanges,
        longEdgeRange: state.filters.longEdgeRange,
        durationRange: state.filters.durationRange,
        dateFilter: state.filters.dateFilter ?? null,
      },
    });
  }

  function queryDefinitionForNavigationRequest(
    request: WorkspaceNavigationRequest,
  ): SearchDefinition {
    return queryDefinitionForWorkspaceBrowseState(
      browseStateForWorkspaceNavigation({
        requestBrowseState: request.browseState,
        liveBrowseState: captureWorkspaceTabBrowseState(),
        emptyBrowseState: createDefaultWorkspaceTabBrowseState(sortField, sortOrder),
        historyMode: request.historyMode,
      }),
    );
  }

  function resetDiscoveryIfNavigationReplacesLive(
    request: WorkspaceNavigationRequest,
  ): void {
    if (
      workspaceNavigationKeepsLiveDiscovery({
        hasRequestBrowseState: request.browseState !== undefined,
        historyMode: request.historyMode,
      })
    ) {
      return;
    }
    if (!request.browseState) clearDiscoveryControls();
  }

  function applySearchResult(
    result: {
      items: AssetSummary[];
      total: number;
      offset: number;
      snippets?: Array<{ assetId: string; text: string }>;
    },
  ) {
    // Serpent-87pd: canvas slots come from beginPage. Replacing the list with
    // the first window here would collapse the scrollbar to 100 items.
    setSearchTotal(result.total);
    setSearchOffset(result.offset + result.items.length);
    setSearchSnippets(
      new Map(
        (result.snippets ?? []).map(
          (snippet) => [snippet.assetId, snippet.text] as const,
        ),
      ),
    );
  }

  function currentSearchScope(
    recursivelySearchFolders = false,
  ): SearchScope | undefined {
    if (activeCollectionId)
      return {
        kind: "collection",
        collectionId: activeCollectionId,
        recursive: collectionRecursive,
      };
    return recursivelySearchFolders
      ? folderSearchScope(assetScope)
      : folderBrowseScope(assetScope, folderRecursive);
  }

  async function reloadCurrentContent(options?: {
    /** Wait for the navigation snapshot before resolving the operation. */
    blockingNavigation?: boolean;
    /** Folder mutations must publish sidebar changes without the browse idle delay. */
    navigationPriority?: "mutation";
  }) {
    if (!library) return;
    if (!showTrash) setFilteredFolderCountRefreshToken((token) => token + 1);
    if (activeSmartCollectionId) {
      await chooseSmartCollection(activeSmartCollectionId);
      return;
    }
    if (showTrash) {
      await loadContent(library, "all", {
        trashMode: true,
        searchScope: { kind: "trash" },
      });
      return;
    }
    const activeTagName = activeTagId
      ? resolveTagScope(tags, activeTagId)?.name
      : undefined;
    const discovery = activeTagName
      ? currentQueryDefinition({ tagFilter: activeTagName })
      : currentQueryDefinition();
    await loadContent(library, assetScope, {
      discovery,
      searchScope: currentSearchScope(discovery.search !== undefined),
      blockingLibraryLoad: options?.blockingNavigation,
      navigationPriority: options?.navigationPriority,
    });
  }

  // Serpent-关联刷新: asset/folder deletions must clear cards immediately
  // instead of waiting for a full searchAssets round trip (~10s on large
  // libraries). Remove ids locally, adjust scope counts, and quietly
  // re-reconcile once in the background (derived sidebar/folder data stays
  // fresh without blocking the user).
  const deferredReconcileTimerRef = useRef<number | undefined>(undefined);
  const applyLocalAssetRemoval = useCallback(
    (
      assetIds: string[],
      options?: {
        removedCount?: number;
        libraryId?: string;
        adjustAllAssetCount?: boolean;
        reconcileOnAssetChange?: boolean;
      },
    ): (() => void) => {
      const operationLibraryId = options?.libraryId ?? libraryRef.current?.libraryId;
      const removalGeneration = ++localAssetRemovalGenerationRef.current;
      let restored = false;
      const previousAssets = assets;
      const previousTrashedAssets = trashedAssets;
      const previousSearchTotal = searchTotal;
      const previousAllAssetCount = allAssetCount;
      const removed = new Set(assetIds);
      const removedCount = options?.removedCount ?? assetIds.length;
      setAssets((current) => removeAssetIdsLocally(current, removed));
      setTrashedAssets((current) => removeAssetIdsLocally(current, removed));
      setSearchTotal((current) => decrementScopeCount(current, removedCount));
      if (options?.adjustAllAssetCount !== false) {
        setAllAssetCount((current) => Math.max(0, current - removedCount));
      }
      // Serpent-关联刷新: fold the deletion into the pagination bookkeeping so
      // an in-flight append cannot resurrect the removed rows.
      const restoreBrowseState = removeLocallyFromBrowse(assetIds, removedCount);
      // Successful managed moves already broadcast a single committed event.
      // Its normal reconciliation covers the page and covers in every window.
      if (options?.reconcileOnAssetChange) return () => undefined;
      if (deferredReconcileTimerRef.current !== undefined) {
        window.clearTimeout(deferredReconcileTimerRef.current);
      }
      deferredReconcileTimerRef.current = window.setTimeout(() => {
        deferredReconcileTimerRef.current = undefined;
        if (
          operationLibraryId !== undefined &&
          libraryRef.current?.libraryId !== operationLibraryId
        ) return;
        // Keep the user's scroll position across the silent reconcile — a
        // replaced first page must not yank the canvas to the bottom.
        const canvas = workspaceCanvasRef.current;
        const scrollTopBefore = canvas?.scrollTop ?? 0;
        void reloadCurrentContentRef.current()
          .catch(() => undefined)
          .finally(() => {
            if (
              operationLibraryId !== undefined &&
              libraryRef.current?.libraryId !== operationLibraryId
            ) return;
            const nextCanvas = workspaceCanvasRef.current;
            if (nextCanvas && nextCanvas.scrollTop !== scrollTopBefore) {
              nextCanvas.scrollTo({ top: scrollTopBefore });
            }
          });
      }, 1500);
      return () => {
        if (
          restored ||
          removalGeneration !== localAssetRemovalGenerationRef.current
        ) return;
        if (
          operationLibraryId !== undefined &&
          libraryRef.current?.libraryId !== operationLibraryId
        ) return;
        restored = true;
        if (deferredReconcileTimerRef.current !== undefined) {
          window.clearTimeout(deferredReconcileTimerRef.current);
          deferredReconcileTimerRef.current = undefined;
        }
        restoreBrowseState();
        setAssets(previousAssets);
        setTrashedAssets(previousTrashedAssets);
        setSearchTotal(previousSearchTotal);
        setAllAssetCount(previousAllAssetCount);
      };
    },
    [
      allAssetCount,
      assets,
      removeLocallyFromBrowse,
      searchTotal,
      trashedAssets,
    ],
  );

  const hasActiveBrowseFiltersForProjection =
    (currentQueryDefinition({ searchValue: null }).filters?.length ?? 0) > 0;
  const applyLocalMoveOut = useCallback(
    (
      targetFolderId: string | null,
      movedAssetIds: string[],
      movedCount: number,
      conflictStrategy?: "keep-both" | "replace" | "skip",
    ): boolean => {
      if (
        !canProjectLocalMoveOut({
          targetFolderId,
          movedAssetIds,
          movedCount,
          conflictStrategy,
          assetScope,
          folderRecursive,
          showTrash,
          activeTagId,
          activeCollectionId,
          activeSmartCollectionId,
          searchValue,
          hasActiveFilters: hasActiveBrowseFiltersForProjection,
          folders,
          linkedFolders,
          folderBrowseEntries,
          loadedAssets: assets,
        })
      ) {
        return false;
      }
      applyLocalAssetRemoval(movedAssetIds, {
        removedCount: movedCount,
        adjustAllAssetCount: false,
        reconcileOnAssetChange: true,
      });
      return true;
    },
    [
      activeCollectionId,
      activeSmartCollectionId,
      activeTagId,
      applyLocalAssetRemoval,
      assetScope,
      assets,
      folderBrowseEntries,
      folderRecursive,
      folders,
      hasActiveBrowseFiltersForProjection,
      linkedFolders,
      searchValue,
      showTrash,
    ],
  );

  function openInlineCollectionRename(collectionId: string, currentName: string) {
    setShowCollectionInput(false);
    setCollectionInputValue("");
    setNewCollectionParentId(null);
    setRenameTarget(null);
    setInlineCollectionRename({ collectionId, value: currentName });
  }

  function cancelInlineCollectionRename() {
    setInlineCollectionRename(null);
  }

  async function commitInlineCollectionRename() {
    const session = inlineCollectionRename;
    if (!session) return;
    const name = session.value.trim();
    if (!name) {
      setInlineCollectionRename(null);
      return;
    }
    if (!api || !library) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    try {
      const result = await api.updateCollection({
        libraryId: targetLibraryId,
        collectionId: session.collectionId,
        name,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!isCurrentLibraryView(viewSession)) return;
      setCollections((current) =>
        current.map((collection) =>
          collection.collectionId === result.value.collectionId
            ? result.value
            : collection,
        ),
      );
      setInlineCollectionRename(null);
      setError(null);
      setNotice(t("toast.collectionRenamed"), result.value.historyEntryId);
    } catch (caught) {
      if (isCurrentLibraryView(viewSession)) {
        setError(toOrganizationMessage(caught, "collection", "rename", locale));
      }
    }
  }

  async function requestDeleteCollection(collectionId: string, name: string) {
    const sourceLibraryId = libraryRef.current?.libraryId;
    const collection = collections.find(
      (candidate) => candidate.collectionId === collectionId,
    );
    const hasContents =
      (collection?.assetCount ?? 0) > 0 ||
      (collection?.childCollectionCount ?? 0) > 0;
    if (
      hasContents &&
      !await requestConfirmation(
        t("command.collection.deleteConfirm", { name }),
      )
    ) {
      return;
    }
    if (libraryRef.current?.libraryId !== sourceLibraryId) return;
    void deleteCollection(collectionId);
  }

  function requestTrashManagedFolder(folderId: string, name: string) {
    void trashManagedFolder(folderId, name);
  }

  async function refreshCollectionSummaries() {
    if (!api || !library) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const result = await api.listCollections({ libraryId: targetLibraryId });
    if (result.ok && isCurrentLibraryView(viewSession)) {
      setCollections(result.value);
    }
  }

  async function createSelectedImageSequence() {
    if (!api || !library || !imageSequenceDialog) return;
    setImageSequenceDialog((current) =>
      current ? { ...current, submitting: true, error: null } : current,
    );
    const result = await api.createImageSequence({
      libraryId: library.libraryId,
      assetIds: imageSequenceDialog.assetIds,
      fps: imageSequenceDialog.fps,
    });
    if (!result.ok) {
      setImageSequenceDialog((current) =>
        current
          ? { ...current, submitting: false, error: messageForPublicError(result.error, locale) }
          : current,
      );
      return;
    }
    setImageSequenceDialog(null);
    clearAssetSelection();
    await reloadCurrentContent();
    setSelectedAssetIds([result.value.assetId]);
  }

  async function openCreateImageSequenceDialog(assetIds: readonly string[]) {
    if (!library || !api) return;
    const resolved = await resolveAssetSummariesForSelection({
      listAssets: (input) => api.listAssets(input),
      libraryId: library.libraryId,
      assetIds,
      loadedAssets: visibleAssets,
    });
    if (!resolved.ok) {
      setError(messageForPublicError(resolved.error, locale));
      return;
    }
    const plan = postImportSequencePlanFromAssets(library.libraryId, resolved.value);
    if (!plan) {
      setImageSequenceDialog({
        assetIds: [...assetIds],
        mode: "create",
        fps: DEFAULT_IMAGE_SEQUENCE_FPS,
        submitting: false,
        error: null,
      });
      return;
    }
    postImportSequencePlanRef.current = plan;
    setImageSequenceConfirmPurpose("create");
    setImageSequenceImportError(null);
    setImageSequenceImportOffer(plan.offer);
  }

  async function updateImageSequenceFps() {
    if (
      !api ||
      !library ||
      !imageSequenceDialog ||
      imageSequenceDialog.mode !== "update" ||
      !imageSequenceDialog.sequenceId
    ) {
      return;
    }
    setImageSequenceDialog((current) =>
      current ? { ...current, submitting: true, error: null } : current,
    );
    const result = await api.setImageSequenceFps({
      libraryId: library.libraryId,
      sequenceId: imageSequenceDialog.sequenceId,
      fps: imageSequenceDialog.fps,
    });
    if (!result.ok) {
      setImageSequenceDialog((current) =>
        current
          ? { ...current, submitting: false, error: messageForPublicError(result.error, locale) }
          : current,
      );
      return;
    }
    setImageSequenceDialog(null);
    await reloadCurrentContent();
  }

  async function dissolveSelectedImageSequence(sequenceId: string) {
    if (!api || !library) return;
    const result = await api.dissolveImageSequence({
      libraryId: library.libraryId,
      sequenceId,
    });
    if (!result.ok) {
      setError(messageForPublicError(result.error, locale));
      return;
    }
    clearAssetSelection();
    await reloadCurrentContent();
  }

  async function dissolveSelectedImageSequences(sequenceIds: string[]) {
    if (!api || !library || sequenceIds.length === 0) return;
    const result = await api.dissolveImageSequences({
      libraryId: library.libraryId,
      sequenceIds,
    });
    if (!result.ok) {
      setError(messageForPublicError(result.error, locale));
      return;
    }
    clearAssetSelection();
    await reloadCurrentContent();
  }
  useEffect(() => {
    reloadCurrentContentRef.current = reloadCurrentContent;
  });

  function visibleBrowseFilters(): FilterClause[] | null {
    if (activeSmartCollectionId) {
      const found = smartCollections.find(
        (collection) => collection.collectionId === activeSmartCollectionId,
      );
      if (!found) return null;
      try {
        const parsed = smartCollectionQueryDefinitionSchema.parse(
          JSON.parse(found.queryDefinition),
        );
        return parsed.filters ?? [];
      } catch {
        return null;
      }
    }
    const activeTagName = activeTagId
      ? resolveTagScope(tags, activeTagId)?.name
      : undefined;
    const definition = activeTagName
      ? currentQueryDefinition({ tagFilter: activeTagName })
      : currentQueryDefinition();
    return definition.filters ?? [];
  }

  function scheduleFilteredBrowseReconcile(delayMs: number): void {
    const operationLibraryId = libraryRef.current?.libraryId;
    if (deferredReconcileTimerRef.current !== undefined) {
      window.clearTimeout(deferredReconcileTimerRef.current);
    }
    deferredReconcileTimerRef.current = window.setTimeout(() => {
      deferredReconcileTimerRef.current = undefined;
      if (
        operationLibraryId !== undefined
        && libraryRef.current?.libraryId !== operationLibraryId
      ) return;
      const canvas = workspaceCanvasRef.current;
      const scrollTopBefore = canvas?.scrollTop ?? 0;
      void reloadCurrentContentRef.current()
        .catch(() => undefined)
        .finally(() => {
          if (
            operationLibraryId !== undefined
            && libraryRef.current?.libraryId !== operationLibraryId
          ) return;
          const nextCanvas = workspaceCanvasRef.current;
          if (nextCanvas && nextCanvas.scrollTop !== scrollTopBefore) {
            nextCanvas.scrollTo({ top: scrollTopBefore });
          }
        });
    }, delayMs);
  }

  function dropAssetsFromFilteredBrowse(assetIds: readonly string[]): void {
    const removed = new Set(assetIds);
    const visible = showTrash ? trashedAssets : assets;
    const removedCount = visible.filter((asset) => removed.has(asset.assetId)).length;
    if (removedCount === 0) return;
    if (showTrash) {
      setTrashedAssets((current) => removeAssetIdsLocally(current, removed));
    } else {
      setAssets((current) => removeAssetIdsLocally(current, removed));
    }
    setSearchTotal((current) => decrementScopeCount(current, removedCount));
    removeLocallyFromBrowse([...assetIds], removedCount);
    scheduleFilteredBrowseReconcile(1500);
  }

  function syncBrowseFilterMembership(change: BrowseMembershipChange): void {
    if (change.kind === "dimensions" && showTrash) return;
    if (!showTrash && (visibleBrowseFilters()?.length ?? 0) > 0) {
      setFilteredFolderCountRefreshToken((token) => token + 1);
    }
    const visible = showTrash ? trashedAssets : assets;
    const next = assetsRemainingAfterMembership(visible, visibleBrowseFilters(), change);
    if (next.assets.length < visible.length) {
      const kept = new Set(next.assets.map((asset) => asset.assetId));
      dropAssetsFromFilteredBrowse(
        visible
          .filter((asset) => !kept.has(asset.assetId))
          .map((asset) => asset.assetId),
      );
      return;
    }
    if (next.reload) scheduleFilteredBrowseReconcile(0);
  }
  syncBrowseFilterMembershipRef.current = syncBrowseFilterMembership;

  async function refreshAfterAutomationScript() {
    try {
      // A script may issue hundreds of write commands. Refresh once after the
      // execution settles so cards retain the current browse scope/selection
      // and Inspector reflects committed metadata without a reload per batch.
      await reloadCurrentContent();
      const selected = selectedAssetIdRef.current;
      if (selected) await refreshTagAndMetadataState(selected);
    } catch (caught) {
      setError(toMessage(caught, t("toast.diskChangedRefreshFailed"), locale));
    }
  }

  const {
    batchAssignTagToSelection,
    batchAssignTagNamesToSelection,
    batchRemoveTagFromSelection,
    batchAddSelectionToCollection,
    batchRemoveSelectionFromCollection,
    trashManagedAssets,
    deleteManagedAssetsFromDisk,
    copyManagedSelectionToLinked,
  } = useBatchActions({
    api: api ?? null,
    library,
    setUiState,
    setTags,
    setCollections,
    setNotice,
    setError,
    // Batch callbacks may outlive the render that started them. Resolve the
    // latest guarded reload function at call time so a completed old-library
    // mutation cannot reload a stale scope after a switch.
    reloadCurrentContent: () => reloadCurrentContentRef.current(),
    applyLocalAssetRemoval,
    isCurrentLibrary: (libraryId) => libraryRef.current?.libraryId === libraryId,
    chooseTag,
    chooseCollection,
    clearAssetSelection,
    reselectAssetIds: (assetIds) => {
      const selected = [...new Set(assetIds)];
      selectedAssetIdsRef.current = selected;
      setSelectedAssetIds(selected);
      setSelectedAssetId(selected.at(-1));
      setAssetSelectionAnchor(selected[0] ?? null);
    },
    activeTagId,
    activeCollectionId,
    onTagsChanged: (action, tagId, assetIds, changedTagName) => {
      const tagName = changedTagName ?? tags.find((tag) => tag.tagId === tagId)?.name;
      if (!tagName) return;
      if (action === "assign") {
        const changed = new Set(assetIds);
        const update = (data: AssetMetadataResult) => !changed.has(data.assetId) ||
          data.tags.some(tag => tag.id === tagId && tag.source === "user") ? data :
          { ...data, tags: [...data.tags, { id: tagId, name: tagName, source: "user" as const }] };
        for (const id of changed) {
          const data = metadataByAssetRef.current.get(id);
          if (data) metadataByAssetRef.current.set(id, update(data));
        }
        setAssetMetadata(data => data && update(data));
        if (selectedAssetIds.length >= 2) rebuildAndApplyMultiEdit(selectedAssetIds);
      }
      syncBrowseFilterMembershipRef.current({
        kind: "tags",
        assetIds,
        addedTagNames: action === "assign" ? [tagName] : [],
        removedTagNames: action === "remove" ? [tagName] : [],
      });
    },
  });

  const removeDeletedManagedFoldersFromSidebar = useCallback(
    (deletedFolderIds: readonly string[]) => {
      setFolders((current) => {
        const removed = new Set(deletedFolderIds);
        let changed = true;
        while (changed) {
          changed = false;
          for (const folder of current) {
            if (
              folder.parentFolderId !== null &&
              removed.has(folder.parentFolderId) &&
              !removed.has(folder.folderId)
            ) {
              removed.add(folder.folderId);
              changed = true;
            }
          }
        }
        return current.filter((folder) => !removed.has(folder.folderId));
      });
    },
    [],
  );

  const {
    trashManagedFolder,
    openDiskDelete,
    removeLinkedFolder,
  } = useFolderDeleteActions({
    api: api ?? null,
    libraryId: library?.libraryId ?? null,
    locale,
    assetScope,
    folders,
    setNotice,
    setError,
    setUiState,
    closePreview: releaseAssetPreviewsBeforeDiskDelete,
    reloadCurrentContent,
    onManagedFoldersTrashed: removeDeletedManagedFoldersFromSidebar,
    onDeletedCurrentScope: () => {
      void chooseFolder("root", { refreshSidebar: true });
      void refreshCollectionSummaries();
    },
  });

  const assetCutState = useAssetCutState(api ?? null, library?.libraryId ?? null);

  const {
    handleOpenExternal,
    handleRevealInFolder,
    handleCopyFilePath,
    handleCopyAssetFiles,
    handleOpenFolderInFileManager,
    handleCopyFolderPath,
    handleCopyFolder,
  } = useShellFileActions({
    api: api ?? null,
    library,
    setError,
    setNotice,
    onClipboardChanged: assetCutState.refresh,
  });

  const copyClipboardSelection = useCallback((operation: 'copy' | 'cut') => {
    if (!library || showTrash || busy) return false;
    if (previewAsset) {
      if (operation === 'cut' || previewAsset.deletedAt) return false;
      const assetIds = clipboardSelectionIds([previewAsset.assetId], [previewAsset]);
      if (assetIds.length === 0) return false;
      void handleCopyAssetFiles(assetIds, 'copy', []);
      return true;
    }
    const focused = readFocusedNavFolder(document.activeElement);
    const folderIds = focused
      ? selectedFolderIds.includes(focused.folderId) ? selectedFolderIds : [focused.folderId]
      : selectedFolderIds;
    const managedIds = folderIds.filter(id => folders.some(folder => folder.folderId === id));
    const assetIds = focused ? [] : clipboardSelectionIds(selectedAssetIds, selectedAssets);
    if (assetIds.length + managedIds.length === 0) return false;
    void handleCopyAssetFiles(assetIds, operation, managedIds);
    return true;
  }, [busy, folders, handleCopyAssetFiles, library, previewAsset, selectedAssetIds, selectedAssets, selectedFolderIds, showTrash]);

  const copyClipboardSelectionRef = useRef(copyClipboardSelection);
  copyClipboardSelectionRef.current = copyClipboardSelection;

  const browsePasteDestination = resolveBrowsePasteDestination({
    libraryOpen: Boolean(library),
    showTrash,
    showTagManagement,
    showPluginSidebarView,
    assetScope,
    selectedFolderId,
  });

  const { pasteIntoFolder, cloneFolder } =
    useFolderOrganizeActions({
      api: api ?? null,
      libraryId: library?.libraryId ?? null,
      locale,
      setNotice,
      setError,
      setUiState,
      reloadCurrentContent,
      onPasteConflict: (plan, targetFolderId) => {
        presentImportConflicts(plan, targetFolderId);
      },
      onPasteSourceFailure: (plan, targetFolderId) => {
        presentImportSourceFailure(plan, targetFolderId);
      },
      onPasteSpaceShortage: presentImportSpacePlan,
      onPasteSequenceOffer: (offer, targetFolderId) => {
        pendingImportTargetFolderIdRef.current = targetFolderId;
        setImageSequenceConfirmPurpose("import");
        setImageSequenceImportOffer(offer);
      },
      onPasteCompleted: (completion) => revealAfterImportRef.current(completion),
      getImportTargetName,
      runImportRpc: runCurrentImportRpc,
    });

  const osClipboardPasteAtRef = useRef(0);
  const pasteOsClipboardFiles = useCallback(
    (folderId: string | null) => {
      const now = Date.now();
      if (now - osClipboardPasteAtRef.current < 400) return;
      osClipboardPasteAtRef.current = now;
      void pasteIntoFolder(folderId).finally(assetCutState.refresh);
    },
    [pasteIntoFolder, assetCutState.refresh],
  );

  const broadcastAssetDragEndRef = useRef<(() => void) | null>(null);
  const importDroppedFilesRef = useRef<
    | ((
        files: File[],
        targetFolderId: string | undefined,
        collectionId: string | undefined,
        transferPayload: ReturnType<typeof externalImportPayload>,
      ) => Promise<void>)
    | null
  >(null);

  const {
    handleAssetsDroppedOnFolder,
    handleAssetsDroppedOnCollection,
    handleAssetsDroppedOnTrash,
  } = useAssetDragDropHandlers({
    api: api ?? null,
    library,
    assets,
    assetScope,
    processAssetDragStateRef,
    onAssetDropHandled: () => broadcastAssetDragEndRef.current?.(),
    setNotice,
    setError,
    setUiState,
    clearAssetSelection,
    trashManagedAssets,
    reloadCurrentContentRef,
    setCollections,
    applyLocalMoveOut,
  });

  const resolveManagedAssetDrop = useCallback(
    async (files: File[]): Promise<string[]> => {
      if (!api || !library) return [];
      const result = await api.resolveManagedAssetDrop({
        libraryId: library.libraryId,
        files,
      });
      return result.ok ? result.value.assetIds : [];
    },
    [api, library],
  );

  const {
    handleFoldersDroppedOnFolder,
    handleFoldersDroppedOnTrash,
  } = useFolderDragDropHandlers({
    api: api ?? null,
    libraryId: library?.libraryId ?? null,
    assetScope,
    folders,
    setNotice,
    setError,
    setUiState,
    reloadCurrentContent,
    onManagedFoldersTrashed: removeDeletedManagedFoldersFromSidebar,
    onDeletedCurrentScope: async () => {
      await chooseFolder("root", { refreshSidebar: true });
    },
  });

  const activeTabPresentation = useMemo(
    () =>
      workspaceTabPresentations.find(
        (item) => item.id === workspaceTabsState.activeTabId,
      ) ?? workspaceTabPresentations[0] ?? null,
    [workspaceTabPresentations, workspaceTabsState.activeTabId],
  );

  const dirtyDraftLabels = useMemo(() => {
    const labels: string[] = [];
    for (const entry of dirtyPluginViews) {
      labels.push(entry.label || t("nav.plugins"));
    }
    if (viewerTextDirty && previewAsset) {
      labels.push(previewAsset.displayName);
    }
    if (
      assetMetadata &&
      selectedAsset &&
      assetMetadata.assetId === selectedAsset.assetId &&
      (editDescription !== (assetMetadata.description ?? "") ||
        editSourceUrl !== (assetMetadata.sourcePageUrl ?? "") ||
        editAuthor !== (assetMetadata.author ?? ""))
    ) {
      labels.push(selectedAsset.displayName);
    }
    return labels;
  }, [
    assetMetadata,
    dirtyPluginViews,
    editAuthor,
    editDescription,
    editSourceUrl,
    previewAsset,
    selectedAsset,
    t,
    viewerTextDirty,
  ]);

  const navigateToInitialWindowLocation = useCallback(
    async (location: WorkspaceNavLocation) => {
      const baseTab = createWorkspaceTabs().tabs[0]!;
      const initialTab: WorkspaceTabSession = {
        ...baseTab,
        location,
        browseState: createDefaultWorkspaceTabBrowseState(sortField, sortOrder),
      };
      const zeroViewport = { scrollTop: 0, scrollProgress: 0, scrollExtent: 0 };
      const navEntries =
        location.kind === "all"
          ? [{ location, viewport: zeroViewport }]
          : [
              { location: { kind: "all" as const }, viewport: zeroViewport },
              { location, viewport: zeroViewport },
            ];
      await replaceInitialTransferredTab({
        tab: initialTab,
        navEntries,
      });
    },
    [replaceInitialTransferredTab, sortField, sortOrder],
  );

  const captureActiveViewerSnapshot = useCallback(
    () => previewModalRef.current?.captureViewerSnapshot?.() ?? null,
    [],
  );

  const {
    isPrimaryWindow,
    windowCount,
    windowAlwaysOnTop,
    toggleWindowAlwaysOnTop,
    openLocationInNewWindow,
    shouldSkipGlobalLayoutPersistence,
    incomingTabDragHover,
    dropIndexResolverRef,
    handleCrossWindowTabDragUpdate,
    handleCrossWindowTabDragCancel,
    handleCrossWindowTabDrop,
    processAssetDragState,
    broadcastAssetDragStart,
    broadcastAssetDragEnd,
    canvasDropHighlight,
    dropActionBadge,
    setSidebarDropActionBadge,
    handleCanvasDragOverCapture,
    handleCanvasDragLeave,
    handleCanvasDropCapture,
    consumePendingViewerSnapshot,
    clearPendingViewerSnapshot,
    unsavedWindowClosePromptOpen,
    dismissUnsavedWindowClosePrompt,
    dirtySummary: unsavedWindowDirtySummary,
    confirmDiscardAndCloseWindow,
  } = useMultiWindowWorkspace({
    shellApi,
    library,
    browserSessionReady,
    setLibraryLoading,
    isPrimaryWindowRef,
    processAssetDragStateRef,
    locale,
    t,
    shortcutPlatform: SHORTCUT_PLATFORM,
    editableTextFocused,
    leftOpen,
    rightOpen,
    navPanelWidth,
    inspectorPanelWidth,
    assetCardSize,
    setLeftOpen,
    setRightOpen,
    applyInitialPanelWidths: setPanelWidths,
    applyInitialCardSize,
    activeTabId: workspaceTabsState.activeTabId,
    activeTabTitle: activeTabPresentation?.title ?? null,
    tabCount: workspaceTabsState.tabs.length,
    extractTransferableTab,
    detachTabForTransfer,
    insertTransferredTab,
    replaceInitialTransferredTab,
    navigateToInitialLocation: navigateToInitialWindowLocation,
    captureActiveViewerSnapshot,
    dirtyDraftLabels,
    assetScope,
    showTrash,
    showTagManagement,
    showPluginSidebarView: activePluginSidebarViewId !== null,
    activeCollectionId,
    activeSmartCollectionId,
    activeTagId,
    findSimilarActive: findSimilarSource !== null,
    previewOpen: Boolean(previewAsset),
    folders,
    linkedFolders,
    collections,
    onMoveOrCopyAssetsToFolder: (folderId, assetIds, mode, context) =>
      handleAssetsDroppedOnFolder(folderId, assetIds, mode, context),
    onAddAssetsToCollection: (collectionId, assetIds, mode, context) =>
      handleAssetsDroppedOnCollection(collectionId, assetIds, mode, context),
    onMoveAssetsToTrash: (assetIds, context) =>
      handleAssetsDroppedOnTrash(assetIds, context),
    onResolveManagedAssetDrop: resolveManagedAssetDrop,
    onFallbackExternalFilesDrop: (
      files,
      targetFolderId,
      targetCollectionId,
      payload,
    ) => {
      void importDroppedFilesRef.current?.(
        files,
        targetFolderId,
        targetCollectionId,
        payload,
      );
    },
  });
  broadcastAssetDragEndRef.current = broadcastAssetDragEnd;
  const tagDragSource = useRef<readonly string[] | null>(null);
  const tagDrag: TagDragActions = {
    source: tagDragSource, badge: setSidebarDropActionBadge,
    assetDrag: () => isInternalAssetDrag(),
    move: async moves => {
      const source = moves[0] && tags.find(tag => inTagBranch(tag.name, moves[0]!.from));
      return source ? handleRenameTagInManagement(source.tagId, movedTagPath(source.name, moves), moves) : false;
    },
    assign: async (path, transfer) => {
      if (!library) return;
      const view = ensureLibraryView(library.libraryId);
      const files = Array.from(transfer.files);
      const ids = parseManagedAssetDrag(transfer);
      broadcastAssetDragEnd();
      if (!view) return;
      const assetIds = ids ?? (files.length ? await resolveManagedAssetDrop(files) : []);
      if (!assetIds.length || !isCurrentLibraryView(view)) return;
      await batchAssignTagNamesToSelection([path], assetIds);
    },
  };

  skipGlobalLayoutPersistenceRef.current = shouldSkipGlobalLayoutPersistence;

  const openFolderInNewWindow = useCallback(
    (folderId: string) => {
      void openLocationInNewWindow(resolveFolderWorkspaceLocation(folderId));
    },
    [openLocationInNewWindow],
  );
  const openCollectionInNewWindow = useCallback(
    (collectionId: string) => {
      void openLocationInNewWindow({
        kind: "collection",
        collectionId,
        recursive: collectionRecursiveRef.current,
      });
    },
    [openLocationInNewWindow],
  );
  const openSmartCollectionInNewWindow = useCallback(
    (collectionId: string) => {
      void openLocationInNewWindow({ kind: "smart-collection", collectionId });
    },
    [openLocationInNewWindow],
  );
  const openTagInNewWindow = useCallback(
    (tagId: string) => {
      void openLocationInNewWindow({ kind: "tag", tagId });
    },
    [openLocationInNewWindow],
  );
  const openTagManagementInNewWindow = useCallback(() => {
    void openLocationInNewWindow({ kind: "tag-management" });
  }, [openLocationInNewWindow]);

  const {
    externalDropActive,
    pasteClipboardImage,
    importDroppedFiles,
    beginInternalAssetDrag,
    isInternalAssetDrag,
    handleExternalDragEnter,
    handleExternalDragLeave,
    handleExternalDragOver,
    handleExternalDrop,
    handleTargetExternalDragOver,
    handleTargetExternalDrop,
    createFolderCardDropHandlers,
  } = useExternalImportHandlers({
    api: api ?? null,
    library,
    busy,
    activeCollectionId,
    autoDetectImageSequences: imageSequencePrefs.autoDetectOnImport,
    detectImageSequences: imageSequencePrefs.detectionEnabled,
    previewBlocksDrop: Boolean(previewAsset),
    managedImportTargetFolderIdRef,
    reloadCurrentContent,
    reloadCurrentContentRef,
    onImportCompleted: async (completion) => {
      await revealAfterImportRef.current(completion);
      offerPostImportSequencesRef.current(completion.assets);
    },
    setUiState,
    setImportProgress,
    runImportRpc: runCurrentImportRpc,
    setError,
    setNotice,
    setConflicts: (plan, targetFolderId) => {
      if (plan === null) clearImportConflictsUi();
      else presentImportConflicts(plan, targetFolderId);
    },
    setSourceFailurePlan: (plan, targetFolderId) => {
      if (plan === null) clearImportSourceFailureUi();
      else presentImportSourceFailure(plan, targetFolderId);
    },
    setSpaceShortagePlan: (plan, targetFolderId) => {
      if (plan === null) clearImportSpaceUi();
      else presentImportSpacePlan(plan, targetFolderId);
    },
    setImageSequenceImportOffer: (offer, targetFolderId) => {
      if (offer) pendingImportTargetFolderIdRef.current = targetFolderId;
      setImageSequenceImportOffer(offer);
    },
    getImportTargetName,
    onFoldersDroppedOnFolder: handleFoldersDroppedOnFolder,
    getManagedAssetDragIds,
    onResolveManagedAssetDrop: resolveManagedAssetDrop,
    onAssetsDroppedOnFolder: (folderId, assetIds, mode) =>
      handleAssetsDroppedOnFolder(folderId, assetIds, mode),
    processAssetDragState,
    isMac: SHORTCUT_PLATFORM === "mac",
  });
  importDroppedFilesRef.current = importDroppedFiles;

  const openOnlineLinkDialog = useCallback(
    (
      folderId: string | null | undefined = managedImportTargetFolderIdRef.current ?? null,
      initialUrl = "",
      initialTitle = "",
    ) => {
      setOnlineLinkDialog({
        open: true,
        initialUrl,
        initialTitle,
        folderId: folderId && !isLibraryRootFolderId(folderId) ? folderId : null,
        busy: false,
      });
    },
    [managedImportTargetFolderIdRef],
  );

  const createTextAssetQuick = useCallback(
    async (folderId: string | null, format: "txt" | "md"): Promise<boolean> => {
      if (!api || !library) return false;
      const targetFolderId =
        folderId && !isLibraryRootFolderId(folderId) ? folderId : undefined;
      setError(null);
      const result = await api.createTextAsset({
        libraryId: library.libraryId,
        ...(targetFolderId ? { folderId: targetFolderId } : {}),
        fileName:
          format === "md"
            ? t("contextMenu.defaultNewMarkdownFileName")
            : t("contextMenu.defaultNewTextFileName"),
        content: "",
      });
      if (!result.ok) {
        setError(toMessage(new LibraryOperationError(result.error), t("toast.importFailed"), locale));
        return false;
      }
      await reloadCurrentContentRef.current();
      const createdId = result.value.asset.assetId;
      setSelectedAssetId(createdId);
      setSelectedAssetIds([createdId]);
      return true;
    },
    [api, library, locale, setError, t],
  );

  const addOnlineAssetQuick = useCallback(
    async (input: {
      url: string;
      kind?: OnlineAssetKind;
      title?: string;
      tags?: string[];
      folderId?: string | null;
    }): Promise<boolean> => {
      if (!api || !library) return false;
      setError(null);
      const result = await api.createOnlineAsset({
        libraryId: library.libraryId,
        ...(input.folderId ? { folderId: input.folderId } : {}),
        url: input.url,
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
      });
      if (!result.ok) {
        setError(toMessage(new LibraryOperationError(result.error), t("toast.importFailed"), locale));
        return false;
      }
      await reloadCurrentContentRef.current();
      setNotice(result.value.descriptor.title);
      return true;
    },
    [api, library, locale, setError, setNotice, t],
  );

  const tryOpenClipboardOnlineLink = useCallback(
    async (
      folderId: string | null,
      clipboardText = "",
      clipboardHtml = "",
    ): Promise<boolean> => {
      const fromEvent = extractOnlineLinkFromClipboard(clipboardText, clipboardHtml);
      const networkApi = (window as RendererWindow).serpent?.network;
      const fromMain = fromEvent?.title
        ? null
        : await networkApi?.readClipboardOnlineLink?.().catch(() => null);
      const extracted = fromMain?.title
        ? fromMain
        : (fromEvent ?? fromMain ?? null);
      if (!extracted) return false;

      const linkPrefs = loadOnlineLinkPreferences();
      if (linkPrefs.pasteBehavior !== "ask") {
        await addOnlineAssetQuick({
          url: extracted.url,
          ...(linkPrefs.pasteBehavior === "auto" ? {} : { kind: linkPrefs.pasteBehavior }),
          ...(extracted.title ? { title: extracted.title } : {}),
          folderId,
        });
        return true;
      }

      openOnlineLinkDialog(folderId, extracted.url, extracted.title ?? "");
      return true;
    },
    [addOnlineAssetQuick, openOnlineLinkDialog],
  );

  // Paste-into-folder entry shared by the keyboard shortcut, Edit menu, and
  // context menus: the clipboard may hold a bitmap image (invisible to the
  // paste event on Windows) or OS file paths — try the image first and fall
  // back to OS file paste. Serpent-a3de58.
  const dispatchClipboardPaste = useCallback(
    (destination: string | null) => {
      if (
        document.activeElement instanceof HTMLIFrameElement ||
        activePluginSidebarViewIdRef.current !== null ||
        previewUsesFormatViewerRef.current
      ) {
        return;
      }
      void pasteClipboardImage({
        targetFolderId: destination ?? undefined,
        onNoClipboardImage: async () => {
          if (await tryOpenClipboardOnlineLink(destination)) return;
          pasteOsClipboardFiles(destination);
        },
      });
    },
    [pasteClipboardImage, pasteOsClipboardFiles, tryOpenClipboardOnlineLink],
  );

  const {
    assetRenameDialog,
    openAssetRename,
    changeAssetRenameValue,
    cancelAssetRename,
    submitAssetRename,
  } = useAssetRename({
    api: api ?? null,
    library,
    visibleAssets,
    reloadCurrentContent,
    setNotice,
    setSelectedAssetId,
    setSelectedAssetIds,
  });

  const folderMutationBridge = useFolderMutationBridge({
    libraryRef, isLibraryViewCurrent: isCurrentLibraryView,
    projectionGate: folderMutationProjectionGateRef.current,
    refreshAbortRef: folderMutationRefreshAbortRef, reloadRef: reloadCurrentContentRef,
    scopeRef: assetScopeRef, historyRef: navHistoryRef,
    setFolders, setLinkedFolders, setSelectedFolderIds,
    setFilteredCountRefreshToken: setFilteredFolderCountRefreshToken,
    onScopeRemapped: (scope) => {
      cancelPendingLibraryReads();
      setAssetScope(scope);
      managedImportTargetFolderIdRef.current = scope;
      if (libraryRef.current) api?.setActiveContext(libraryRef.current.libraryId, scope);
    },
    onHistoryChanged: syncNavHistoryUi,
  });

  const {
    inlineFolderEdit,
    openInlineFolderCreate,
    openInlineFolderRename,
    changeInlineFolderEdit,
    cancelInlineFolderEdit,
    commitInlineFolderEdit,
  } = useInlineFolderEdit({
    api: api ?? null,
    library,
    setNotice,
    captureLibraryViewToken: ensureLibraryView,
    isLibraryViewCurrent: isCurrentLibraryView,
    ...folderMutationBridge,
    onPostCommitError: (caught, libraryViewToken) => {
      if (
        !isCurrentLibraryView(libraryViewToken)
        || libraryRef.current?.libraryId !== libraryViewToken.libraryId
      ) return;
      setError(toMessage(caught, t("toast.readAssetsFailed"), locale));
    },
    isLinkedFolderId: (folderId) =>
      parseLinkedVirtualFolderId(folderId) !== null ||
      linkedFolders.some((folder) => folder.folderId === folderId),
  });

  const reloadSmartCollections = useCallback(async () => {
    if (!api || !library) return;
    const listResult = await api.listSmartCollections({
      libraryId: library.libraryId,
    });
    if (listResult.ok) setSmartCollections(listResult.value);
  }, [api, library]);

  const {
    inlineSmartCollectionEdit,
    openInlineSmartCollectionCreate,
    openInlineSmartCollectionRename,
    changeInlineSmartCollectionEdit,
    cancelInlineSmartCollectionEdit,
    commitInlineSmartCollectionEdit,
  } = useInlineSmartCollectionEdit({
    api: api ?? null,
    library,
    getQueryDefinition: () => currentQueryDefinition(),
    setNotice,
    reloadSmartCollections,
    onCreated: (collection) => {
      void chooseSmartCollection(collection.collectionId);
    },
  });

  const resolveManagedFolderName = useCallback(
    (folderId: string) => {
      const managed = folders.find((folder) => folder.folderId === folderId)?.name;
      if (managed !== undefined) return managed;
      const linkedRoot = linkedFolders.find(
        (folder) => folder.folderId === folderId,
      )?.displayName;
      if (linkedRoot !== undefined) return linkedRoot;
      const virtual = parseLinkedVirtualFolderId(folderId);
      if (virtual) return linkedDirectoryName(virtual.relativePath) || undefined;
      return undefined;
    },
    [folders, linkedFolders],
  );

  function requestTrashFolder(folderId: string, name: string) {
    // 2026-09-15 用户决定：链接文件夹没有「移入回收站」。这里对链接目标直接落空，
    // 而不是退回旧的逐文件系统回收站路径（链接文件夹请用「移除链接文件夹」或
    // 「强制从硬盘删除」）。
    if (
      parseLinkedVirtualFolderId(folderId)
      || linkedFolders.some((folder) => folder.folderId === folderId)
    ) {
      return;
    }
    requestTrashManagedFolder(folderId, name);
  }

  function setEntityAppearance(
    target: EntityAppearanceTarget,
    appearance: EntityAppearance | null,
  ) {
    if (!api || !library) return;
    void (async () => {
      try {
        const result = await api.setEntityAppearance({
          libraryId: library.libraryId,
          target,
          appearance,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        const next = result.value.appearance;
        switch (target.kind) {
          case "managed-folder":
            setFolders((current) =>
              current.map((folder) =>
                folder.folderId === target.id ? { ...folder, appearance: next } : folder,
              ),
            );
            return;
          case "linked-folder":
            setLinkedFolders((current) =>
              current.map((folder) =>
                folder.folderId === target.id ? { ...folder, appearance: next } : folder,
              ),
            );
            return;
          case "collection":
            setCollections((current) =>
              current.map((collection) =>
                collection.collectionId === target.id
                  ? { ...collection, appearance: next }
                  : collection,
              ),
            );
            return;
          case "smart-collection":
            setSmartCollections((current) =>
              current.map((collection) =>
                collection.collectionId === target.id
                  ? { ...collection, appearance: next }
                  : collection,
              ),
            );
        }
      } catch (caught) {
        setError(toMessage(caught, t("toast.appearanceFailed"), locale));
      }
    })();
  }

  function chooseFolderCover(folderIds: readonly string[]) {
    if (!api || !library || folderIds.length === 0) return;
    void (async () => {
      try {
        const result = await api.setFolderCover({
          libraryId: library.libraryId,
          folderIds: [...folderIds],
        });
        if (!result.ok) {
          if (result.error.code === "CANCELLED") return;
          throw new LibraryOperationError(result.error);
        }
        patchFolderCustomCoverIds(result.value.folderIds, result.value.hasCustomCover);
        setFolderBrowseRefreshToken((token) => token + 1);
      } catch (caught) {
        setError(toMessage(caught, t("error.code.FOLDER_COVER_UNSUPPORTED"), locale));
      }
    })();
  }

  function openFolderCoverLibraryPicker(folderIds: readonly string[]) {
    if (!library || folderIds.length === 0) return;
    const images = visibleAssets.filter(
      (asset) => asset.mediaType === "image" && !asset.deletedAt,
    );
    const selected = images.find((asset) => selectedIdSet.has(asset.assetId));
    setFolderCoverPicker({
      folderIds: [...folderIds],
      assetId: selected?.assetId ?? "",
    });
  }

  function applyFolderCoverFromLibrary(assetId: string) {
    if (!api || !library || !folderCoverPicker || !assetId) return;
    const { folderIds } = folderCoverPicker;
    void (async () => {
      try {
        const result = await api.setFolderCoverFromAsset({
          libraryId: library.libraryId,
          folderIds,
          assetId,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        patchFolderCustomCoverIds(result.value.folderIds, result.value.hasCustomCover);
        setFolderCoverPicker(null);
        setFolderBrowseRefreshToken((token) => token + 1);
      } catch (caught) {
        setError(toMessage(caught, t("error.code.FOLDER_COVER_UNSUPPORTED"), locale));
      }
    })();
  }

  function applyUpdatedCustomCoverAsset(updatedAsset: AssetSummary) {
    setAssets((current) => mergeAssetSummaries(current, [updatedAsset]));
    setThumbnailFailures((current) => {
      if (!current.has(updatedAsset.assetId)) return current;
      const next = new Map(current);
      next.delete(updatedAsset.assetId);
      return next;
    });
    if (library) {
      const targetLibraryId = library.libraryId;
      setLayoutThumbnailArtifacts((current) => {
        const ids = current.libraryId === targetLibraryId
          ? new Map(current.ids)
          : new Map<string, string>();
        if (updatedAsset.thumbnailArtifactId) {
          ids.set(updatedAsset.assetId, updatedAsset.thumbnailArtifactId);
        } else {
          ids.delete(updatedAsset.assetId);
        }
        return { libraryId: targetLibraryId, ids };
      });
    }
    if (updatedAsset.width && updatedAsset.height) {
      applyBrowseGeometryPatchesRef.current(
        new Map([[updatedAsset.assetId, { width: updatedAsset.width, height: updatedAsset.height }]]),
      );
    }
  }

  function applyAssetCustomCoverFromLibrary(coverAsset: AssetSummary) {
    if (!api || !library || !customCoverPickerAssetId) return;
    const targetAssetId = customCoverPickerAssetId;
    setCustomCoverPickerAssetId(null);
    void (async () => {
      try {
        const result = await api.setAssetCustomCover({
          libraryId: library.libraryId,
          assetId: targetAssetId,
          coverAssetId: coverAsset.assetId,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        applyUpdatedCustomCoverAsset(result.value.asset);
      } catch (caught) {
        setError(toMessage(caught, t("error.code.UNSUPPORTED_MEDIA_TYPE"), locale));
      }
    })();
  }

  function setAssetCustomCoverFromFile(asset: AssetSummary) {
    if (!api || !library) return;
    void (async () => {
      try {
        const result = await api.setAssetCustomCoverFromFileDialog({
          libraryId: library.libraryId,
          assetId: asset.assetId,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        if (!result.value.canceled) {
          applyUpdatedCustomCoverAsset(result.value.asset);
        }
      } catch (caught) {
        setError(toMessage(caught, t("error.code.UNSUPPORTED_MEDIA_TYPE"), locale));
      }
    })();
  }

  function clearAssetCustomCover(asset: AssetSummary) {
    if (!api || !library) return;
    void (async () => {
      try {
        const result = await api.clearAssetCustomCover({
          libraryId: library.libraryId,
          assetId: asset.assetId,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        applyUpdatedCustomCoverAsset(result.value.asset);
      } catch (caught) {
        setError(toMessage(caught, t("error.code.UNSUPPORTED_MEDIA_TYPE"), locale));
      }
    })();
  }

  function useAssetAsFolderCover(assetId: string, folderId: string) {
    if (!api || !library) return;
    void (async () => {
      try {
        const result = await api.setFolderCoverFromAsset({
          libraryId: library.libraryId,
          folderIds: [folderId],
          assetId,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        patchFolderCustomCoverIds(result.value.folderIds, result.value.hasCustomCover);
        setFolderBrowseRefreshToken((token) => token + 1);
      } catch (caught) {
        setError(toMessage(caught, t("error.code.FOLDER_COVER_UNSUPPORTED"), locale));
      }
    })();
  }

  function clearFolderCover(folderIds: readonly string[]) {
    if (!api || !library || folderIds.length === 0) return;
    void (async () => {
      try {
        const result = await api.clearFolderCover({
          libraryId: library.libraryId,
          folderIds: [...folderIds],
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        patchFolderCustomCoverIds(result.value.folderIds, result.value.hasCustomCover);
        setFolderBrowseRefreshToken((token) => token + 1);
      } catch (caught) {
        setError(toMessage(caught, t("error.code.FOLDER_COVER_UNSUPPORTED"), locale));
      }
    })();
  }

  function patchFolderCustomCoverIds(folderIds: readonly string[], hasCustomCover: boolean) {
    setFolderCustomCoverIds((current) => {
      const next = new Set(current);
      for (const folderId of folderIds) {
        if (hasCustomCover) next.add(folderId);
        else next.delete(folderId);
      }
      return next;
    });
  }

  // Serpent-vf8x: folder create/rename/trash chords (mac ⌘ / Windows Ctrl).
  useFolderCommandShortcuts({
    enabled: Boolean(library) && !showTrash,
    platform: SHORTCUT_PLATFORM,
    previewOpen: Boolean(previewAsset),
    browseManagedFolderId: selectedFolderId ?? null,
    selectedFolderCardIds: selectedFolderIds,
    selectedAssetCount: selectedAssetIds.length,
    resolveManagedFolderName,
    canCutFolder: (id) => folders.some(folder => folder.folderId === id),
    canRenameFolder: (folderId) =>
      (parseLinkedVirtualFolderId(folderId) !== null && linkedFolders.some(folder => folder.folderId === parseLinkedVirtualFolderId(folderId)?.linkedFolderId && folder.status === "available")) ||
      folders.some((folder) => folder.folderId === folderId) ||
      linkedFolders.some(
        (folder) => folder.folderId === folderId && folder.status === "available",
      ),
    canOpenFolder: (folderId) => {
      if (folders.some((folder) => folder.folderId === folderId)) return true;
      const virtual = parseLinkedVirtualFolderId(folderId);
      const rootId = virtual?.linkedFolderId ?? folderId;
      return linkedFolders.some(
        (folder) => folder.folderId === rootId && folder.status === "available",
      );
    },
    openFolderInFileManager: (folderId) => {
      void handleOpenFolderInFileManager(folderId);
    },
    createSubfolder: (parentFolderId) => {
      setLeftOpen(true);
      cancelInlineSmartCollectionEdit();
      openInlineFolderCreate(parentFolderId);
    },
    cutFolders: (folderIds) => { void handleCopyAssetFiles([], "cut", folderIds); },
    copyFolder: (folderId) => {
      void handleCopyFolder(folderId);
    },
    copyFolderPath: (folderId) => {
      void handleCopyFolderPath(folderId);
    },
    pasteIntoFolder: (folderId) => {
      dispatchClipboardPaste(folderId);
    },
    renameFolder: (folderId, currentName) => {
      cancelInlineSmartCollectionEdit();
      openInlineFolderRename(folderId, currentName);
    },
    trashManagedFolder: (folderId, name) => {
      requestTrashFolder(folderId, name);
    },
    // Serpent-d7acfa：多选文件夹卡片时快捷键对全部选中项生效（复用既有的
    // 混合选择入口，托管/链接/根目录的跳过规则保持一致）。
    trashFolders: (folderIds) => {
      void trashMixedSelection([], folderIds);
    },
    deleteFolders: (folderIds) => {
      requestSelectionDiskDelete([], folderIds);
    },
    deleteFolderFromDisk: (folderId, name) => {
      const virtual = parseLinkedVirtualFolderId(folderId);
      if (virtual) {
        openDiskDelete({
          kind: "linked-child",
          folderId,
          linkedFolderId: virtual.linkedFolderId,
          relativePath: virtual.relativePath,
          name,
        });
        return;
      }
      if (linkedFolders.some((folder) => folder.folderId === folderId)) {
        openDiskDelete({
          kind: "linked-child",
          folderId,
          linkedFolderId: folderId,
          relativePath: "",
          name,
        });
        return;
      }
      openDiskDelete({ kind: "managed", folderId, name });
    },
  });

  useCollectionCommandShortcuts({
    enabled: Boolean(library) && !showTrash,
    platform: SHORTCUT_PLATFORM,
    previewOpen: Boolean(previewAsset),
    createSubcollection: (parentCollectionId) => {
      cancelInlineSmartCollectionEdit();
      setShowCollectionInput(true);
      setCollectionInputValue("");
      setNewCollectionParentId(parentCollectionId);
    },
    renameCollection: (collectionId, currentName) => {
      cancelInlineSmartCollectionEdit();
      openInlineCollectionRename(collectionId, currentName);
    },
    deleteCollection: requestDeleteCollection,
  });

  async function executeSearchDefinition(
    definition: SearchDefinition,
    navigation?: WorkspaceNavigationRequest,
    reloadViewport?: WorkspaceNavViewport,
  ) {
    if (!api || !library) return;
    const request = createWorkspaceNavigationRequest(navigation, "none");
    if (!request.isCurrent()) return;
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    const requestGeneration = ++searchRequestGenerationRef.current;
    const includeIgnored =
      request.browseState?.showIgnoredItems ?? showIgnoredItems;
    // Resolve once so the first page and every subsequent page use exactly
    // the same scope even if sidebar state changes while the request is live.
    const searchScope = activeSmartCollectionId
      ? undefined
      : currentSearchScope(definition.search !== undefined);
    const result = await api.openBrowseSession({
      libraryId: targetLibraryId,
      query: definition.search ?? null,
      filters: definition.filters,
      scope: searchScope,
      ...(activeSmartCollectionId
        ? { smartCollectionId: activeSmartCollectionId }
        : {}),
      sort: definition.sort,
      // Serpent-87pd: first window only; scrollbar jumps fetch other offsets.
      limit: BROWSE_PAGE_SIZE,
      showIgnored: includeIgnored,
    });
    if (
      !request.isCurrent() ||
      !isCurrentLibraryView(viewSession) ||
      requestGeneration !== searchRequestGenerationRef.current
    ) {
      if (result.ok) void api.closeBrowseSession({ libraryId: targetLibraryId, sessionId: result.value.sessionId });
      return;
    }
    if (!result.ok) throw new LibraryOperationError(result.error);
    resetBrowsePaginationPreservingVisibleLayout();
    setShowTrash(false);
    setShowTagManagement(false);
    tagManagementViewStateRef.current = DEFAULT_TAG_MANAGEMENT_VIEW_STATE;
    setTagManagementInitialState(DEFAULT_TAG_MANAGEMENT_VIEW_STATE);
    setTagManagementSessionKey((k) => k + 1);
    setActivePluginSidebarViewId(null);
    if (!tagFilter.trim()) setActiveTagId(null);
    setActiveSmartCollectionId(null);
    const pendingTabSelection = pendingWorkspaceTabSelectionRef.current;
    const selectionNow = selectedAssetIdsRef.current;
    const pageAssetIds = new Set(result.value.items.map((item) => item.assetId));
    // A browse response used to clear the selection unconditionally. Keep a
    // selection whose ids are all on the returned page so a click is not
    // wiped when the in-flight or follow-up search lands.
    const selectionStillOnPage =
      selectionNow.length > 0
      && selectionNow.every((id) => pageAssetIds.has(id));
    if (pendingTabSelection?.isCurrent()) {
      setSelectedAssetIds([...pendingTabSelection.selectedAssetIds]);
      setSelectedAssetId(pendingTabSelection.selectedAssetId ?? undefined);
      selectionAnchorRef.current = pendingTabSelection.selectedAssetId;
      pendingWorkspaceTabSelectionRef.current = null;
    } else if (selectionStillOnPage) {
      if (pendingTabSelection) pendingWorkspaceTabSelectionRef.current = null;
    } else {
      if (pendingTabSelection) pendingWorkspaceTabSelectionRef.current = null;
      if (!pendingRevealRef.current) {
        clearAssetSelection({ preserveFolders: true });
      }
    }
    applySearchResult(result.value);
    // Serpent-ws4k: subsequent pages must reuse the same query/scope/sort.
    if (activeSmartCollectionId) {
      registerBrowseSmartCollectionPage(beginBrowsePageClearingSimilar, {
        libraryId: targetLibraryId,
        collectionId: activeSmartCollectionId,
        sessionId: result.value.sessionId,
        items: result.value.items,
        total: result.value.total,
        offset: result.value.offset,
        snippets: result.value.snippets,
      });
      setUiState("ready");
    } else {
      registerBrowseSearchPage(beginBrowsePageClearingSimilar, {
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        filters: definition.filters,
        scope: searchScope,
        sort: definition.sort,
        showIgnored: includeIgnored,
        sessionId: result.value.sessionId,
        target: "assets",
        items: result.value.items,
        total: result.value.total,
        offset: result.value.offset,
        snippets: result.value.snippets,
      });
    }
    if (
      shouldRestoreViewportAfterBrowseReload(
        request.deferReveal ? "silent" : "submit",
      )
    ) {
      finishWorkspaceNavigation(
        request,
        reloadViewport ?? captureWorkspaceNavViewport(workspaceCanvasRef.current),
      );
    }
    return result.value;
  }

  function showSemanticResults(
    items: AssetSummary[],
    rankedAssetIds: readonly string[],
    rankedPageSize: SemanticSearchPageSize,
    source?: FindSimilarSource,
  ) {
    if (!library) return;
    setShowTrash(false);
    setShowTagManagement(false);
    setActivePluginSidebarViewId(null);
    setActiveSmartCollectionId(null);
    if (!pendingRevealRef.current) clearAssetSelection({ preserveFolders: true });
    const definition = currentQueryDefinition();
    const registrationSort: SortDefinition | undefined = source
      ? (searchSortField === "relevance" ? undefined : { field: searchSortField, order: searchSortOrder })
      : definition.sort;
    registerBrowseSearchPage(beginBrowsePageClearingSimilar, semanticBrowseRegistration({
      libraryId: library.libraryId,
      query: definition.search ?? null,
      filters: definition.filters,
      scope: currentSearchScope(definition.search !== undefined),
      sort: registrationSort,
      showIgnored: showIgnoredItems,
      rankedAssetIds,
      rankedPageSize,
      items,
      ...(source ? { similaritySourceAssetId: source.assetId } : {}),
    }));
    if (source) setFindSimilarSource(source);
  }

  async function orderSemanticAssetIds(input: {
    libraryId: string;
    relevanceAssetIds: readonly string[];
    field: SearchSortField;
    order: SortDefinition["order"];
    filters?: FilterClause[];
    scope?: SearchScope;
    showIgnored: boolean;
    shouldContinue: () => boolean;
  }): Promise<readonly string[] | null> {
    if (input.field === "relevance" || input.relevanceAssetIds.length <= 1 || !api) {
      return input.relevanceAssetIds;
    }
    const sorted = await api.searchAssets({
      libraryId: input.libraryId,
      query: null,
      filters: input.filters,
      scope: input.scope,
      sort: { field: input.field, order: input.order },
      idsOnly: true,
      showIgnored: input.showIgnored,
    });
    if (!input.shouldContinue()) return null;
    if (!sorted.ok) throw new LibraryOperationError(sorted.error);
    return orderRelevanceIdsBySortedIds({
      relevanceAssetIds: input.relevanceAssetIds,
      sortedAssetIds: sorted.value.assetIds ?? [],
    });
  }

  async function resortActiveSemanticResults(
    snapshot: ActiveSemanticResultSnapshot,
    field: SearchSortField,
    order: SortDefinition["order"],
  ): Promise<void> {
    if (!api || !library || snapshot.libraryId !== library.libraryId) return;
    const generation = ++semanticSortGenerationRef.current;
    const shouldContinue = () =>
      semanticSortGenerationRef.current === generation
      && activeSemanticResultRef.current === snapshot
      && workerRecoveryStateRef.current === 'ready';
    try {
      const definition = currentQueryDefinition();
      const orderedIds = await orderSemanticAssetIds({
        libraryId: snapshot.libraryId,
        relevanceAssetIds: snapshot.relevanceAssetIds,
        field,
        order,
        filters: definition.filters,
        scope: currentSearchScope(definition.search !== undefined),
        showIgnored: showIgnoredItems,
        shouldContinue,
      });
      if (!orderedIds || !shouldContinue()) return;
      if (orderedIds.length === 0) {
        showSemanticResults([], [], snapshot.pageSize, snapshot.similaritySource);
        return;
      }
      const firstPage = await fetchFirstRankedBrowsePage({
        api,
        libraryId: snapshot.libraryId,
        rankedAssetIds: orderedIds,
        pageSize: snapshot.pageSize,
        shouldContinue,
      });
      if (!firstPage || !shouldContinue()) return;
      if (!firstPage.ok) throw new LibraryOperationError(firstPage.error);
      showSemanticResults(
        firstPage.value.items,
        firstPage.value.rankedAssetIds,
        snapshot.pageSize,
        snapshot.similaritySource,
      );
    } catch (caught) {
      if (shouldContinue()) {
        setError(toMessage(caught, t("toast.searchFailed"), locale));
      }
    }
  }

  async function runSemanticSearch(query: string, silent?: () => boolean, cancellationRetry = 0) {
    if (!api || !library) return;
    if (silent && (previewAssetRef.current || previewRestoringRef.current)) return;
    const modelId = embeddingSelectionRef.current;
    if (!modelId) return;
    const searchPreferences = loadSemanticSearchPreferences();
    const pageSize = searchPreferences.pageSize;
    const definition = currentQueryDefinition();
    const searchScope = currentSearchScope(definition.search !== undefined);
    const request = silent
      ? { isCurrent: silent }
      : beginWorkspaceNavigationRequest("none");
    try {
      if (!silent) await closeAssetPreview(false);
      if (!request.isCurrent()) return;
      const [ranked, keyword] = await Promise.all([
        api.embeddingSearch({
          libraryId: library.libraryId,
          modelId,
          query,
          filters: definition.filters,
          scope: searchScope,
          showIgnored: showIgnoredItems,
        }),
        api.searchAssets({
          libraryId: library.libraryId,
          query: definition.search ?? null,
          filters: definition.filters,
          scope: searchScope,
          idsOnly: true,
          showIgnored: showIgnoredItems,
        }),
      ]);
      if (!request.isCurrent()) return;
      if (!ranked.ok) throw new LibraryOperationError(ranked.error);
      if (ranked.value.cancelled) {
        if (cancellationRetry < 1 && request.isCurrent()) {
          await new Promise((resolve) => window.setTimeout(resolve, 50));
          if (request.isCurrent()) await runSemanticSearch(query, silent, cancellationRetry + 1);
        }
        return;
      }
      const keywordAssetIds = keyword.ok ? (keyword.value.assetIds ?? []) : [];
      const rankedAssetIds = mergeKeywordAndSemanticRanks({
        keywordAssetIds,
        semanticAssetIds: ranked.value.assetIds,
      });
      if (rankedAssetIds.length === 0) {
        activeSemanticResultRef.current = null;
        const notice = semanticSearchNotice({
          ...ranked.value,
          matched: 0,
          textOnly: isEmbeddingServiceSelectionId(modelId) && embeddingServiceTextOnly(embeddingService?.modalities),
        });
        setNotice(t(notice.key, notice.params));
        if (ranked.value.phase === "ready") {
          showSemanticResults([], [], pageSize);
        }
        return;
      }
      activeSemanticResultRef.current = {
        libraryId: library.libraryId,
        relevanceAssetIds: rankedAssetIds,
        pageSize,
      };
      const orderedIds = await orderSemanticAssetIds({
        libraryId: library.libraryId,
        relevanceAssetIds: rankedAssetIds,
        field: searchSortField,
        order: searchSortOrder,
        filters: definition.filters,
        scope: searchScope,
        showIgnored: showIgnoredItems,
        shouldContinue: () => request.isCurrent(),
      });
      if (!orderedIds || !request.isCurrent()) return;
      const firstPage = await fetchFirstRankedBrowsePage({
        api,
        libraryId: library.libraryId,
        rankedAssetIds: orderedIds,
        pageSize,
        shouldContinue: () => request.isCurrent(),
      });
      if (!request.isCurrent() || !firstPage) return;
      if (!firstPage.ok) throw new LibraryOperationError(firstPage.error);
      showSemanticResults(
        firstPage.value.items,
        firstPage.value.rankedAssetIds,
        pageSize,
      );
      setNotice(null);
    } catch (caught) {
      if (request.isCurrent()) {
        if (workerRecoveryStateRef.current === 'ready') setError(toMessage(caught, t("toast.searchFailed"), locale));
        if (!silent) setWorkspaceNavigationPending(false);
      }
    } finally {
      if (request.isCurrent()) setUiState("ready");
    }
  }

  async function describeSimilarSource(assetId: string): Promise<FindSimilarSource | null> {
    if (!api || !library) return null;
    const known = assetsRef.current.find((asset) => asset.assetId === assetId);
    const listed = known
      ? null
      : await api.listAssets({
          libraryId: library.libraryId,
          recursive: true,
          assetIds: [assetId],
        });
    if (listed && !listed.ok) throw new LibraryOperationError(listed.error);
    const asset = known ?? listed?.value[0];
    const layoutThumbId =
      (layoutThumbnailArtifacts.libraryId === library.libraryId
        ? layoutThumbnailArtifacts.ids.get(assetId)
        : undefined)
      || (virtualBrowseLayout
        ? virtualLayoutEntryForAsset(virtualBrowseLayout, assetId)?.previewArtifactId
        : undefined)
      || browseLayout.find((entry) => entry.assetId === assetId)?.previewArtifactId
      || null;
    const coverUrl = asset
      ? resolveSimilarSourceCoverUrl({
          libraryId: library.libraryId,
          asset,
          layoutPreviewArtifactId: layoutThumbId,
        })
      : null;
    return {
      libraryId: library.libraryId,
      workspaceTabId: workspaceTabsState.activeTabId,
      assetId,
      displayName: asset?.displayName ?? "",
      coverUrl,
    };
  }

  async function runFindSimilar(
    assetId: string,
    navigation?: WorkspaceNavigationRequest,
  ) {
    if (!api || !library) return;
    const modelId = embeddingSelectionRef.current;
    if (!modelId) return;
    let source = assetsRef.current.find((asset) => asset.assetId === assetId);
    if (!source) {
      const listed = await api.listAssets({ libraryId: library.libraryId, recursive: true, assetIds: [assetId] });
      if (!listed.ok) return;
      source = listed.value[0];
    }
    const sourceModalities = isSemanticSearchModelId(modelId)
      ? LOCAL_SEMANTIC_ENCODE_MODALITIES
      : embeddingService
        ? embeddingInputModalitiesForAdapter(embeddingService.adapter, embeddingService.modalities)
        : [];
    if (!source || !canFindSimilarForAsset(source, sourceModalities)) return;
    const preferences = loadSemanticSearchPreferences();
    const token = ++findSimilarTokenRef.current;
    const polling = () =>
      findSimilarTokenRef.current === token && (navigation?.isCurrent() ?? true);
    let page;
    try {
      page = await resolveFindSimilar({
        query: async () => {
          const result = await api.embeddingSimilar({
            libraryId: library.libraryId,
            modelId,
            assetId,
            filters: currentQueryDefinition().filters,
            scope: currentSearchScope(currentQueryDefinition().search !== undefined),
          });
          if (!result.ok) throw new LibraryOperationError(result.error);
          return { status: result.value.status, assetIds: result.value.assetIds };
        },
        shouldContinue: polling,
        delay: (milliseconds) => new Promise((resolve) => {
          window.setTimeout(resolve, milliseconds);
        }),
        onPreparing: () => setNotice(t("settings.semanticSearch.similarPreparing")),
      });
    } catch (caught) {
      if (polling() && workerRecoveryStateRef.current === 'ready') setError(toMessage(caught, t("toast.searchFailed"), locale));
      return;
    }
    if (!page || !polling()) return;
    if (page.status === "unsupported") {
      setNotice(t("settings.semanticSearch.similarUnsupported"));
      return;
    }
    if (page.status === "unavailable") {
      setNotice(t("settings.semanticSearch.similarUnavailable"));
      return;
    }
    if (page.status === "failed") {
      setNotice(t("settings.semanticSearch.similarFailed"));
      return;
    }
    const request = navigation ?? beginWorkspaceNavigationRequest("push");
    if (!request.isCurrent()) return;
    try {
      if (!navigation) await closeAssetPreview(false);
      if (!request.isCurrent()) return;
      const source = await describeSimilarSource(assetId);
      if (!request.isCurrent() || !source) return;
      if (page.assetIds.length === 0) {
        activeSemanticResultRef.current = null;
        showSemanticResults([], [], preferences.pageSize, source);
        setNotice(t("settings.semanticSearch.similarEmpty"));
      } else {
        activeSemanticResultRef.current = {
          libraryId: library.libraryId,
          relevanceAssetIds: page.assetIds,
          pageSize: preferences.pageSize,
          similaritySource: source,
        };
        const definition = currentQueryDefinition();
        const orderedIds = await orderSemanticAssetIds({
          libraryId: library.libraryId,
          relevanceAssetIds: page.assetIds,
          field: searchSortField,
          order: searchSortOrder,
          filters: definition.filters,
          scope: currentSearchScope(definition.search !== undefined),
          showIgnored: showIgnoredItems,
          shouldContinue: () => request.isCurrent(),
        });
        if (!orderedIds || !request.isCurrent()) return;
        const firstPage = await fetchFirstRankedBrowsePage({
          api,
          libraryId: library.libraryId,
          rankedAssetIds: orderedIds,
          pageSize: preferences.pageSize,
          shouldContinue: () => request.isCurrent(),
        });
        if (!request.isCurrent() || !firstPage) return;
        if (!firstPage.ok) throw new LibraryOperationError(firstPage.error);
        showSemanticResults(
          firstPage.value.items,
          firstPage.value.rankedAssetIds,
          preferences.pageSize,
          source,
        );
        setNotice(null);
      }
      if (!navigation) {
        recordNavigation({ kind: "similar", assetId }, request);
        finishWorkspaceNavigation(request);
      }
    } catch (caught) {
      if (request.isCurrent()) {
        if (workerRecoveryStateRef.current === 'ready') setError(toMessage(caught, t("toast.searchFailed"), locale));
        if (!navigation) setWorkspaceNavigationPending(false);
      }
    } finally {
      if (request.isCurrent()) setUiState("ready");
    }
  }

  async function runSearch(
    event?: FormEvent,
    silent?: () => boolean,
  ) {
    event?.preventDefault();
    if (workerRecoveryStateRef.current !== 'ready') return;
    if (
      (searchValue.trim() && !parseSearchExpressionDetailed(searchValue).ok) ||
      (tagFilterMode === "expression" && tagFilterExpression.trim()
        && !parseSearchExpressionDetailed(tagFilterExpression, "tags").ok)
    ) return;
    if (event) {
      searchHistoryDismissedUntilInputRef.current = true;
      setSearchHistoryOpen(false);
      setSearchHistoryActiveIndex(-1);
    }
    if (!api || !library) return;
    const semanticQuery = searchValue.trim();
    const semantic = loadSemanticSearchPreferences();
    if (semantic.searchMode === "semantic" && embeddingSelectionRef.current && semanticQuery) {
      await runSemanticSearch(semanticQuery, silent);
      return;
    }
    if (silent && (previewAssetRef.current || previewRestoringRef.current)) {
      return;
    }
    if (silent) {
      try {
        await executeSearchDefinition(currentQueryDefinition(), {
          historyMode: "none",
          isCurrent: silent,
          deferReveal: true,
        });
      } catch (caught) {
        if (silent() && workerRecoveryStateRef.current === 'ready') setError(toMessage(caught, t("toast.searchFailed"), locale));
      } finally {
        if (silent()) setUiState("ready");
      }
      return;
    }
    const reloadViewport = captureWorkspaceNavViewport(workspaceCanvasRef.current);
    const request = beginWorkspaceNavigationRequest("none");
    try {
      await closeAssetPreview(false);
      if (!request.isCurrent()) return;
      const definition = currentQueryDefinition();
      const result = await executeSearchDefinition(
        definition,
        request,
        reloadViewport,
      );
      // Serpent-huvw: discovery debounce / reload must not toast "搜索完成"
      // and wipe AI completion / error toasts.
      if (result) {
        setNotice(t("toast.searchDone", { total: result.total }));
      }
    } catch (caught) {
      if (request.isCurrent()) {
        if (workerRecoveryStateRef.current === 'ready') setError(toMessage(caught, t("toast.searchFailed"), locale));
        setWorkspaceNavigationPending(false);
      }
    } finally {
      if (request.isCurrent()) setUiState("ready");
    }
  }

  useEffect(() => {
    const searchIsInvalid = Boolean(searchValue.trim()) && !parseSearchExpressionDetailed(searchValue).ok;
    const tagExpressionIsInvalid = tagFilterMode === "expression"
      && Boolean(tagFilterExpression.trim())
      && !parseSearchExpressionDetailed(tagFilterExpression, "tags").ok;
    // Keep the current cards in place while the user is typing an incomplete
    // expression. Do not send the last valid AST as a new Worker request.
    if (searchIsInvalid || tagExpressionIsInvalid) return;
    const hasDiscoveryInput = Boolean(
      searchValue.trim() ||
      colorFilter.trim() ||
      formatFilter.trim() ||
      (tagFilterMode === "selection" && tagFilter.trim()) ||
      (tagFilterMode === "expression" && tagFilterExpression.trim()) ||
      ratingFilter.trim() ||
      favoriteFilter !== "any" ||
      sourceUrlFilter !== "any" ||
      availabilityFilter !== "any" ||
      widthRange.min ||
      widthRange.max ||
      heightRange.min ||
      heightRange.max ||
      aspectRatioRange.min ||
      aspectRatioRange.max ||
      aspectRatioRanges.length > 0 ||
      durationRange.min ||
      durationRange.max ||
      longEdgeRange.min ||
      longEdgeRange.max ||
      dateFilter !== null ||
      sortField !== "name" ||
      sortOrder !== "asc",
    );
    const skippedSignature = skipDiscoveryReloadSignatureRef.current;
    if (skippedSignature !== null) {
      skipDiscoveryReloadSignatureRef.current = null;
      if (skippedSignature === JSON.stringify(currentQueryDefinition())) {
        hadDiscoveryInput.current = hasDiscoveryInput;
        return;
      }
    }
    const shouldClearPreviousResults =
      hadDiscoveryInput.current && !hasDiscoveryInput;
    hadDiscoveryInput.current = hasDiscoveryInput;
    if (
      !library ||
      showTrash ||
      // Serpent-eaxs: entering tag management clears discovery controls; the
      // debounced "clear filters → show all" reload must not fire behind the
      // management page — its response handler closes the page and dumps the
      // user back on 所有资产. Explicit submit (runSearch) still exits.
      showTagManagement ||
      showPluginSidebarView ||
      (!hasDiscoveryInput && !shouldClearPreviousResults)
    )
      return;
    return scheduleScopedSearch(workspaceTabTransitionRef, 200, (isCurrent) => {
      if (previewAssetRef.current || previewRestoringRef.current) return;
      const query = searchValue.trim();
      if (query) {
        publishSearchHistory(
          rememberSearchQuery(window.localStorage, library.libraryId, query),
        );
      }
      void runSearch(undefined, isCurrent);
    });
    // Search execution reads the current scope and API from the same render;
    // only discovery controls should restart the debounce timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    library,
    showTrash,
    showTagManagement,
    showPluginSidebarView,
    searchValue,
    colorFilter,
    excludeColorFilter,
    colorSimilarity,
    formatFilter,
    excludeFormatFilter,
    tagFilter,
    tagFilterExpression,
    tagFilterMode,
    tagFilterLastValidExpression,
    excludeTagFilter,
    excludedTagFilter,
    includeAiTagFilter,
    ratingFilter,
    excludeRatingFilter,
    includeAiRatingFilter,
    favoriteFilter,
    sourceUrlFilter,
    availabilityFilter,
    excludeAvailabilityFilter,
    widthRange,
    heightRange,
    aspectRatioRange,
    aspectRatioRanges,
    durationRange,
    longEdgeRange,
    dateFilter,
    sortField,
    sortOrder,
  ]);

  useEffect(() => {
    const prev = lastSearchSortRef.current;
    if (prev.field === searchSortField && prev.order === searchSortOrder) return;
    lastSearchSortRef.current = { field: searchSortField, order: searchSortOrder };
    if (
      !library ||
      showTrash ||
      showTagManagement ||
      showPluginSidebarView ||
      previewAssetRef.current ||
      previewRestoringRef.current
    ) {
      return;
    }
    const activeSemantic = activeSemanticResultRef.current;
    if (activeSemantic && activeSemantic.libraryId === library.libraryId) {
      void resortActiveSemanticResults(activeSemantic, searchSortField, searchSortOrder);
      return;
    }
    const query = searchValue.trim();
    if (!query || !parseSearchExpressionDetailed(query).ok) return;
    if (
      tagFilterMode === "expression" &&
      tagFilterExpression.trim() &&
      !parseSearchExpressionDetailed(tagFilterExpression, "tags").ok
    ) {
      return;
    }
    return scheduleScopedSearch(workspaceTabTransitionRef, 120, (isCurrent) => {
      if (previewAssetRef.current || previewRestoringRef.current) return;
      void runSearch(undefined, isCurrent);
    });
    // Only react to search-sort changes here; query/filter changes use the discovery effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library, searchSortField, searchSortOrder]);

  async function chooseSmartCollection(
    collectionId: string,
    navigation?: WorkspaceNavigationRequest,
  ) {
    if (!api || !library) return;
    const request = createWorkspaceNavigationRequest(navigation);
    if (!request.isCurrent()) return;
    if (request.historyMode === "push") saveCurrentWorkspaceHistoryViewport();
    const targetLibraryId = library.libraryId;
    const viewSession = ensureLibraryView(targetLibraryId);
    if (!viewSession) return;
    acknowledgeWorkspaceNavigation(
      {
        kind: "smart-collection",
        collectionId,
      },
      { updateTabLocation: request.historyMode === "push" },
    );
    await closeAssetPreview(false, request.historyMode === "push");
    if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
    try {
      const definition = queryDefinitionForNavigationRequest(request);
      const includeIgnored =
        request.browseState?.showIgnoredItems ?? showIgnoredItems;
      const result = await api.openBrowseSession({
        libraryId: targetLibraryId,
        query: definition.search ?? null,
        ...(definition.filters ? { filters: definition.filters } : {}),
        smartCollectionId: collectionId,
        ...(definition.sort ? { sort: definition.sort } : {}),
        limit: BROWSE_PAGE_SIZE,
        showIgnored: includeIgnored,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!request.isCurrent() || !isCurrentLibraryView(viewSession)) return;
      managedImportTargetFolderIdRef.current = undefined;
      closeContextMenu();
      resetBrowsePaginationPreservingVisibleLayout();
      applyWorkspaceTabBrowseStateForNavigation(request);
      setShowTrash(false);
      setShowTagManagement(false);
      setActivePluginSidebarViewId(null);
      setActiveTagId(null);
      setActiveCollectionId(null);
      setActiveSmartCollectionId(collectionId);
      setAssetScope("all");
      clearAssetSelection();
      resetDiscoveryIfNavigationReplacesLive(request);
      api.setActiveContext(targetLibraryId);
      setSmartCollections((current) =>
        current.map((collection) =>
          collection.collectionId === collectionId
            ? { ...collection, assetCount: result.value.total }
            : collection,
        ),
      );
      applySearchResult(result.value);
      registerBrowseSmartCollectionPage(beginBrowsePageClearingSimilar, {
        libraryId: targetLibraryId,
        collectionId,
        sessionId: result.value.sessionId,
        items: result.value.items,
        total: result.value.total,
        offset: result.value.offset,
        snippets: result.value.snippets,
      });
      recordNavigation({ kind: "smart-collection", collectionId }, request);
      if (!request.deferReveal) finishWorkspaceNavigation(request);
    } catch (caught) {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) {
        setError(toMessage(caught, t("toast.smartCollectionRunFailed"), locale));
        setWorkspaceNavigationPending(false);
        setUiState("ready");
      }
    } finally {
      if (request.isCurrent() && isCurrentLibraryView(viewSession)) setUiState("ready");
    }
  }

  async function renameSmartCollection(collectionId: string, name: string) {
    if (!api || !library || !name.trim()) return;
    try {
      const result = await api.updateSmartCollection({
        libraryId: library.libraryId,
        collectionId,
        name: name.trim(),
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setSmartCollections((current) =>
        current.map((collection) =>
          collection.collectionId === collectionId ? result.value : collection,
        ),
      );
      setNotice(t("toast.smartCollectionRenamed"), result.value.historyEntryId);
    } catch (caught) {
      setError(toMessage(caught, t("toast.smartCollectionRenameFailed"), locale));
    }
  }

  async function updateSmartCollectionQuery(collectionId: string) {
    if (!api || !library) return;
    const definition = currentQueryDefinition();
    if (!hasMeaningfulSmartCollectionCondition(definition)) {
      setError(t("toast.smartCollectionNeedsCondition"));
      return;
    }
    try {
      const result = await api.updateSmartCollection({
        libraryId: library.libraryId,
        collectionId,
        queryDefinitionJson: JSON.stringify(definition),
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setSmartCollections((current) =>
        current.map((collection) =>
          collection.collectionId === collectionId ? result.value : collection,
        ),
      );
      setNotice(t("toast.smartCollectionUpdated"), result.value.historyEntryId);
    } catch (caught) {
      setError(toMessage(caught, t("toast.smartCollectionUpdateFailed"), locale));
    }
  }

  async function deleteSmartCollection(collectionId: string) {
    if (!api || !library) return;
    try {
      const result = await api.deleteSmartCollection({
        libraryId: library.libraryId,
        collectionId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setSmartCollections((current) =>
        current.filter(
          (collection) => collection.collectionId !== collectionId,
        ),
      );
      if (activeSmartCollectionId === collectionId) {
        await closeAssetPreview(false);
        setActiveSmartCollectionId(null);
        await loadContent(library, "all");
      }
      const deletedScName = smartCollections.find((sc) => sc.collectionId === collectionId)?.name;
      setNotice(
        deletedScName
          ? t("toast.smartCollectionDeletedNamed", { name: deletedScName })
          : t("toast.smartCollectionDeleted"),
        result.value.historyEntryId,
      );
    } catch (caught) {
      setError(toMessage(caught, t("toast.smartCollectionDeleteFailed"), locale));
    }
  }

  loadAiContentForAssetRef.current = loadAiContentForAsset;
  rebuildAndApplyMultiEditRef.current = rebuildAndApplyMultiEdit;
  refreshAfterAiRef.current = async (assetId: string) => {
    try {
      await refreshTagAndMetadataState(assetId);
    } catch {
      // Best-effort; AI content load still proceeds.
    }
    await loadAiContentForAsset(assetId);
    // Multi-selection: the batch-edit Inspector reads the multiEdit model
    // built from per-asset metadata (intersection), so every selected
    // asset's metadata must be fresh before the model is rebuilt — the
    // primary alone was refreshed above (Serpent-c9r3 regression: batch AI
    // analysis completed but the Inspector stayed stale until a reselect).
    if (selectedAssetIdsRef.current.length >= 2) {
      const ids = [...new Set(selectedAssetIdsRef.current)];
      for (const id of ids) {
        if (id === assetId) continue;
        try {
          await refreshTagAndMetadataState(id);
        } catch {
          // Best-effort per asset; the rebuild still proceeds.
        }
      }
      rebuildAndApplyMultiEdit(ids);
    }
  };

  async function revealAfterImport(completion: {
    assets: AssetSummary[];
  }): Promise<void> {
    // Folder cards are backed by a separate direct-child query from the asset
    // page. A successful import can create a new managed folder without
    // changing the current browse scope, so explicitly invalidate that query
    // before revealing the imported assets.
    setFolderBrowseRefreshToken((token) => token + 1);
    const reveal = pendingRevealFromAssets(completion.assets);
    if (!reveal) {
      await reloadCurrentContent({ blockingNavigation: true });
      return;
    }
    pendingRevealRef.current = reveal;
    if (!currentScopeShowsRevealAssets(assetScope, completion.assets)) {
      const target = sharedBrowseScopeForAssets(completion.assets);
      if (target) {
        await chooseFolder(target, { blockingNavigation: true });
        return;
      }
    }
    await reloadCurrentContent({ blockingNavigation: true });
  }
  revealAfterImportRef.current = revealAfterImport;

  async function showAssetInContainingFolder(assetId: string) {
    const asset =
      visibleAssets.find((item) => item.assetId === assetId) ??
      assets.find((item) => item.assetId === assetId);
    if (!asset || asset.deletedAt) return;
    const scope = browseScopeForAsset(asset);
    if (!scope) return;
    pendingRevealRef.current = {
      assetIds: [asset.assetId],
      focusAssetId: asset.assetId,
    };
    const alreadyThere =
      !showTrash &&
      activeCollectionId === null &&
      activeSmartCollectionId === null &&
      assetScope === scope;
    if (alreadyThere) {
      pendingRestoredFocusRef.current = asset.assetId;
      setSelectedAssetIds([asset.assetId]);
      setSelectedAssetId(asset.assetId);
      setAssetSelectionAnchor(asset.assetId);
      const card = Array.from(
        workspaceCanvasRef.current?.querySelectorAll<HTMLElement>(
          "[data-asset-id]",
        ) ?? [],
      ).find((candidate) => candidate.dataset.assetId === asset.assetId);
      card?.scrollIntoView({ block: "center", inline: "center" });
      return;
    }
    await chooseFolder(scope);
  }

  function offerPostImportImageSequences(importedAssets: readonly AssetSummary[]) {
    if (!library) return;
    if (!imageSequencePrefs.detectionEnabled) return;
    if (imageSequencePrefs.autoDetectOnImport) return;
    const plan = postImportSequencePlanFromAssets(
      library.libraryId,
      importedAssets,
    );
    if (!plan) return;
    postImportSequencePlanRef.current = plan;
    setImageSequenceConfirmPurpose("import");
    setImageSequenceImportError(null);
    setImageSequenceImportOffer(plan.offer);
  }
  offerPostImportSequencesRef.current = offerPostImportImageSequences;

  // --- Existing operations ---

  async function handleSubmitOnlineLink(input: OnlineLinkDialogSubmitInput) {
    if (!api || !library) return;
    const targetFolderId = onlineLinkDialog.folderId ?? undefined;
    setOnlineLinkDialog((prev) => ({ ...prev, busy: true }));
    setError(null);
    try {
      const { remember, ...payload } = input;
      if (remember !== undefined) {
        saveOnlineLinkPreferences({
          version: 1,
          pasteBehavior: remember ? (payload.kind ?? "auto") : "ask",
        });
      }
      const ok = await addOnlineAssetQuick({
        ...payload,
        folderId: targetFolderId ?? null,
      });
      if (!ok) return;
      setOnlineLinkDialog({ open: false, initialUrl: "", initialTitle: "", folderId: null, busy: false });
    } finally {
      setOnlineLinkDialog((prev) => (prev.open ? { ...prev, busy: false } : prev));
    }
  }

  async function handleRefreshOnlineAsset(assetId: string) {
    if (!api || !library) return;
    const result = await api.refreshOnlineAsset({
      libraryId: library.libraryId,
      assetId,
      refreshCover: true,
    });
    if (!result.ok) {
      setError(toMessage(new LibraryOperationError(result.error), t("online.loadFailedTitle"), locale));
      return;
    }
    setNotice(t("online.infoRefreshed"));
    await reloadCurrentContent();
  }

  async function handleOpenOnlineOriginalUrl(assetId: string) {
    if (!api || !library) return;
    const res = await api.readOnlineAsset({ libraryId: library.libraryId, assetId });
    if (res.ok) {
      void (window as RendererWindow).serpent?.shell?.openExternalUrl(res.value.descriptor.url);
    }
  }

  async function importAssets(
    kind: "files" | "folder",
    targetFolderId: string | null | undefined = managedImportTargetFolderIdRef.current,
  ) {
    if (!api || !library) return;
    pendingImportTargetFolderIdRef.current = targetFolderId;
    const startedAt = Date.now();
    setUiState("importing");
    setError(null);
    setNotice(null);
    try {
      const sequenceFlags = imageSequenceImportFlags(imageSequencePrefs);
      const result = await runCurrentImportRpc(() =>
        kind === "files"
          ? api.importFiles({
              libraryId: library.libraryId,
              targetFolderId: targetFolderId ?? undefined,
              ...sequenceFlags,
            })
          : api.importFolder({
              libraryId: library.libraryId,
              targetFolderId: targetFolderId ?? undefined,
              ...sequenceFlags,
            }),
      );
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          setNotice(t("toast.importCancelled"));
          return;
        }
        throw new LibraryOperationError(result.error);
      }
      const completion = applyImportPrepareResult(result.value, {
        onConflicts: (plan) => presentImportConflicts(plan, targetFolderId),
        onSourceFailure: (plan) => presentImportSourceFailure(plan, targetFolderId),
        onSpaceShortage: (plan) => presentImportSpacePlan(plan, targetFolderId),
        onSequenceOffer: (offer) => {
          pendingImportTargetFolderIdRef.current = targetFolderId;
          setImageSequenceConfirmPurpose("import");
          setImageSequenceImportOffer(offer);
        },
      });
      if (!completion) return;
      if (shouldNotifyImportCompletion(completion)) {
        setNotice(importSummaryMessage(completion, locale, getImportTargetName(targetFolderId)), undefined, completion.undoToken);
      }
      await revealAfterImport(completion);
      offerPostImportImageSequences(completion.assets);
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      showBlockingError(
        t("dialog.blockingError.importFailed"),
        toMessage(caught, t("toast.importFailed"), locale),
      );
    } finally {
      setImportProgress(null);
      setUiState("ready");
    }
  }

  async function resolveImportSpace(
    decision: "import-first-fitting" | "cancel",
  ) {
    if (!api || !library || !importSpacePlan || importSpaceSubmitting) return;
    const plan = importSpacePlan;
    const targetFolderId = importSpaceTargetFolderIdRef.current;
    setImportSpaceSubmitting(true);
    setUiState("importing");
    try {
      const result = await runCurrentImportRpc(() => api.resolveImportSpace({
        libraryId: library.libraryId,
        spaceImportId: plan.spaceImportId,
        decision,
      }));
      if (!result.ok) throw new LibraryOperationError(result.error);
      if ("cancelled" in result.value) {
        clearImportSpaceUi();
        return;
      }

      clearImportSpaceUi();
      const completion = applyImportPrepareResult(result.value, {
        onConflicts: (next) => presentImportConflicts(next, targetFolderId),
        onSourceFailure: (next) => presentImportSourceFailure(next, targetFolderId),
        onSpaceShortage: (next) => presentImportSpacePlan(next, targetFolderId),
        onSequenceOffer: (offer) => {
          pendingImportTargetFolderIdRef.current = targetFolderId;
          setImageSequenceConfirmPurpose("import");
          setImageSequenceImportOffer(offer);
        },
      });
      if (!completion) return;
      if (shouldNotifyImportCompletion(completion)) {
        setNotice(
          importSummaryMessage(completion, locale, getImportTargetName(targetFolderId)),
          undefined,
          completion.undoToken,
        );
      }
      await revealAfterImport(completion);
      offerPostImportImageSequences(completion.assets);
    } catch (caught) {
      setError(toMessage(caught, t("toast.importFailed"), locale));
    } finally {
      setImportProgress(null);
      setImportSpaceSubmitting(false);
      setUiState("ready");
    }
  }

  async function importEagleLibrary(
    sourceKind?: "library" | "pack",
    options?: { placeInSourceSubfolder?: boolean },
  ) {
    if (!api || !library || importProgress) return;
    const startedAt = Date.now();
    setLibraryTransferKind("import");
    setError(null);
    setNotice(null);
    try {
      const result = await runCurrentImportRpc(() =>
        api.importEagleLibrary({
          libraryId: library.libraryId,
          ...(sourceKind ? { sourceKind } : {}),
          ...(options?.placeInSourceSubfolder !== undefined
            ? { placeInSourceSubfolder: options.placeInSourceSubfolder }
            : {}),
        }),
      );
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          setNotice(t("toast.importCancelled"));
          return;
        }
        throw new LibraryOperationError(result.error);
      }
      if (shouldNotifyImportCompletion(result.value)) setNotice(importSummaryMessage(result.value, locale));
      setFolderBrowseRefreshToken((token) => token + 1);
      await reloadCurrentContent({ blockingNavigation: true });
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      showBlockingError(
        t("dialog.blockingError.importFailed"),
        toMessage(caught, t("toast.importFailed"), locale),
      );
    } finally {
      setImportProgress(null);
    }
  }

  async function importBillfishLibrary(
    sourceKind?: "library" | "pack",
    options?: { placeInSourceSubfolder?: boolean },
  ) {
    if (!api || !library || importProgress) return;
    const startedAt = Date.now();
    setLibraryTransferKind("import");
    setError(null);
    setNotice(null);
    try {
      const result = await runCurrentImportRpc(() =>
        api.importBillfishLibrary({
          libraryId: library.libraryId,
          ...(sourceKind ? { sourceKind } : {}),
          ...(options?.placeInSourceSubfolder !== undefined
            ? { placeInSourceSubfolder: options.placeInSourceSubfolder }
            : {}),
        }),
      );
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          setNotice(t("toast.importCancelled"));
          return;
        }
        throw new LibraryOperationError(result.error);
      }
      if (shouldNotifyImportCompletion(result.value)) setNotice(importSummaryMessage(result.value, locale));
      setFolderBrowseRefreshToken((token) => token + 1);
      await reloadCurrentContent({ blockingNavigation: true });
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      showBlockingError(
        t("dialog.blockingError.importFailed"),
        toMessage(caught, t("toast.importFailed"), locale),
      );
    } finally {
      setImportProgress(null);
    }
  }

  async function confirmImageSequenceImportOffer(input: {
    action: "import-sequence" | "import-selected";
    firstFrame: number;
    fps: number;
    lastFrame: number;
    sequenceIndex: number;
    applyToRest: boolean;
  }) {
    if (!api || !library || !imageSequenceImportOffer) return;
    if (isPostImportSequenceOfferId(imageSequenceImportOffer.offerId)) {
      const plan = postImportSequencePlanRef.current;
      if (!plan) {
        setImageSequenceImportOffer(null);
        return;
      }
      setImageSequenceImportSubmitting(true);
      setImageSequenceImportError(null);
      try {
        const { groups, nextSequenceIndex } = postImportFrameGroupsForAction({
          action: input.action,
          applyToRest: input.applyToRest,
          firstFrame: input.firstFrame,
          lastFrame: input.lastFrame,
          sequenceIndex: input.sequenceIndex,
          plan,
        });
        let createdAssetId: string | null = null;
        for (const assetIds of groups) {
          const result = await api.createImageSequence({
            libraryId: library.libraryId,
            assetIds,
            fps: input.fps,
          });
          if (!result.ok) throw new LibraryOperationError(result.error);
          createdAssetId = result.value.assetId;
        }
        if (nextSequenceIndex !== null) {
          setImageSequenceImportIndex(nextSequenceIndex);
        } else {
          postImportSequencePlanRef.current = null;
          setImageSequenceImportOffer(null);
        }
        if (imageSequenceConfirmPurpose === "create" && createdAssetId) {
          clearAssetSelection();
          await reloadCurrentContent({ blockingNavigation: true });
          setSelectedAssetIds([createdAssetId]);
        } else {
          await reloadCurrentContent({ blockingNavigation: true });
        }
      } catch (caught) {
        setImageSequenceImportError(
          toMessage(caught, t("toast.importFailed"), locale),
        );
      } finally {
        setImageSequenceImportSubmitting(false);
      }
      return;
    }
    const startedAt = Date.now();
    setImageSequenceImportSubmitting(true);
    setImageSequenceImportError(null);
    setUiState("importing");
    try {
      const result = await runCurrentImportRpc(() =>
        api.confirmImageSequenceImport({
          libraryId: library.libraryId,
          offerId: imageSequenceImportOffer.offerId!,
          action: input.action,
          sequenceIndex: input.sequenceIndex,
          firstFrame: input.firstFrame,
          lastFrame: input.lastFrame,
          fps: input.fps,
          applyToRest: input.applyToRest,
        }),
      );
      if (!result.ok) throw new LibraryOperationError(result.error);
      const completion = applyImportPrepareResult(result.value, {
        onConflicts: (plan) => {
          setImageSequenceImportOffer(null);
          setImportProgress(null);
          presentImportConflicts(plan, pendingImportTargetFolderIdRef.current);
        },
        onSourceFailure: (plan) => {
          setImageSequenceImportOffer(null);
          setImportProgress(null);
          presentImportSourceFailure(plan, pendingImportTargetFolderIdRef.current);
        },
        onSpaceShortage: (plan) => {
          setImageSequenceImportOffer(null);
          setImportProgress(null);
          presentImportSpacePlan(plan, pendingImportTargetFolderIdRef.current);
        },
        onSequenceOffer: (offer) => {
          pendingImportTargetFolderIdRef.current ??= managedImportTargetFolderIdRef.current;
          setImageSequenceConfirmPurpose("import");
          setImageSequenceImportOffer(offer);
        },
      });
      if (!completion) return;
      if (shouldNotifyImportCompletion(completion)) {
        setNotice(importSummaryMessage(completion, locale, getImportTargetName(pendingImportTargetFolderIdRef.current)), undefined, completion.undoToken);
      }
      await revealAfterImport(completion);
      const nextSequenceIndex = input.sequenceIndex + 1;
      if (
        !input.applyToRest &&
        nextSequenceIndex < imageSequenceImportOffer.sequences.length
      ) {
        setImageSequenceImportIndex(nextSequenceIndex);
      } else {
        setImageSequenceImportOffer(null);
        playTaskCompletionSound(startedAt);
      }
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      setImageSequenceImportError(
        toMessage(caught, t("toast.importFailed"), locale),
      );
    } finally {
      setImageSequenceImportSubmitting(false);
      setUiState("ready");
    }
  }

  async function resolveImportConflictsWith(
    plan: ImportConflictPlan,
    name: RememberedNameConflictDecision,
    duplicate: RememberedDuplicateDecision,
  ) {
    if (!api || !library) return;
    if (!canBeginImportDecisionSubmit(importDecisionSubmittingRef.current)) return;
    importDecisionSubmittingRef.current = true;
    setImportDecisionSubmitting(true);
    const startedAt = Date.now();
    setUiState("importing");
    try {
      const result = await runCurrentImportRpc(() =>
        api.resolveImport({
          importId: plan.importId,
          suspectedDuplicate: duplicate,
          nameConflict: name,
        }),
      );
      if (!result.ok) throw new LibraryOperationError(result.error);
      completedImportIdRef.current = plan.importId;
      clearImportConflictsUi();
      setImportProgress(null);
      setLibraryTransferKind("import");
      if (shouldNotifyImportCompletion(result.value)) {
        setNotice(
          importSummaryMessage(result.value, locale, getImportTargetName(pendingImportTargetFolderIdRef.current)),
          undefined,
          result.value.undoToken,
        );
      }
      await revealAfterImport(result.value);
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      clearImportConflictsUi();
      setImportProgress(null);
      setLibraryTransferKind("import");
      const code =
        caught instanceof LibraryOperationError ? caught.code : "";
      if (
        shouldSuppressImportContinueError({
          code,
          importId: plan.importId,
          completedImportId: completedImportIdRef.current,
          isInFlightRequest: true,
        })
      ) {
        return;
      }
      showBlockingError(
        t("dialog.blockingError.importContinueFailed"),
        toMessage(caught, t("toast.continueImportFailed"), locale),
      );
    } finally {
      importDecisionSubmittingRef.current = false;
      setImportDecisionSubmitting(false);
      setUiState("ready");
    }
  }
  resolveImportConflictsRef.current = resolveImportConflictsWith;

  async function skipImportSourceFailureWith(input: {
    applyToRest: boolean;
  }) {
    if (!api || !library || !importSourceFailurePlan) return;
    if (!canBeginImportDecisionSubmit(importDecisionSubmittingRef.current)) return;
    const plan = importSourceFailurePlan;
    importDecisionSubmittingRef.current = true;
    setImportDecisionSubmitting(true);
    const startedAt = Date.now();
    setUiState("importing");
    try {
      const result = await runCurrentImportRpc(() =>
        api.skipImportSourceFailure({
          importId: plan.importId,
          applyToRest: input.applyToRest,
        }),
      );
      if (!result.ok) throw new LibraryOperationError(result.error);
      const completion = applyImportPrepareResult(result.value, {
        onConflicts: (next) => {
          clearImportSourceFailureUi();
          presentImportConflicts(next, pendingImportTargetFolderIdRef.current);
        },
        onSourceFailure: (next) => presentImportSourceFailure(next, pendingImportTargetFolderIdRef.current),
        onSpaceShortage: (next) => {
          clearImportSourceFailureUi();
          presentImportSpacePlan(next, pendingImportTargetFolderIdRef.current);
        },
        onSequenceOffer: (offer) => {
          clearImportSourceFailureUi();
          pendingImportTargetFolderIdRef.current ??= managedImportTargetFolderIdRef.current;
          setImageSequenceConfirmPurpose("import");
          setImageSequenceImportOffer(offer);
        },
      });
      if (!completion) return;
      completedImportIdRef.current = plan.importId;
      clearImportSourceFailureUi();
      setImportProgress(null);
      setLibraryTransferKind("import");
      if (shouldNotifyImportCompletion(completion)) {
        setNotice(importSummaryMessage(completion, locale, getImportTargetName(pendingImportTargetFolderIdRef.current)), undefined, completion.undoToken);
      }
      await revealAfterImport(completion);
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      clearImportSourceFailureUi();
      clearImportConflictsUi();
      setImportProgress(null);
      setLibraryTransferKind("import");
      const code =
        caught instanceof LibraryOperationError ? caught.code : "";
      if (
        shouldSuppressImportContinueError({
          code,
          importId: plan.importId,
          completedImportId: completedImportIdRef.current,
          isInFlightRequest: true,
        })
      ) {
        return;
      }
      showBlockingError(
        t("dialog.blockingError.importContinueFailed"),
        toMessage(caught, t("toast.continueImportFailed"), locale),
      );
    } finally {
      importDecisionSubmittingRef.current = false;
      setImportDecisionSubmitting(false);
      setUiState("ready");
    }
  }

  async function abandonSourceFailure() {
    if (!api || !importSourceFailurePlan) return;
    const plan = importSourceFailurePlan;
    clearImportSourceFailureUi();
    setImportProgress(null);
    try {
      const result = await api.abandonImport({ importId: plan.importId });
      if (!result.ok) throw new LibraryOperationError(result.error);
    } catch (caught) {
      setError(toMessage(caught, t("toast.cancelPendingImportFailed"), locale));
    }
  }

  function confirmNameConflictDialog() {
    if (!conflicts) return;
    if (rememberNameConflict) {
      rememberNameConflictDecision(nameDecision);
    }
    const prefs = loadImportConflictPreferences();
    const next = nextImportConflictPhaseAfterName(conflicts, prefs);
    if (next === "duplicate") {
      setConflictPhase("duplicate");
      return;
    }
    void resolveImportConflictsWith(
      conflicts,
      nameDecision,
      duplicateDecision,
    );
  }

  function confirmContentDuplicateDialog() {
    if (!conflicts) return;
    if (rememberDuplicate) {
      rememberDuplicateDecision(duplicateDecision);
    }
    void resolveImportConflictsWith(
      conflicts,
      nameDecision,
      duplicateDecision,
    );
  }

  async function abandonConflicts() {
    if (!api || !conflicts) return;
    const plan = conflicts;
    clearImportConflictsUi();
    setImportProgress(null);
    try {
      const result = await api.abandonImport({ importId: plan.importId });
      if (!result.ok) throw new LibraryOperationError(result.error);
    } catch (caught) {
      setError(toMessage(caught, t("toast.cancelPendingImportFailed"), locale));
    }
  }

  async function refreshAssets() {
    if (!api || !library) return;
    const startedAt = Date.now();
    setUiState("loading");
    try {
      const result = await api.refreshAssets({ libraryId: library.libraryId });
      if (!result.ok) throw new LibraryOperationError(result.error);
      await reloadCurrentContent();
      const selected = selectedAssetIdRef.current;
      if (selected) await refreshAfterAiRef.current(selected);
      setNotice(
        result.value.changedCount
          ? t("toast.diskSynced", { count: result.value.changedCount })
          : t("toast.diskUpToDate"),
      );
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      setError(toMessage(caught, t("toast.refreshFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function importFolderAsLinked(parentFolderId: string | null = null) {
    if (!api || !library) return;
    const startedAt = Date.now();
    setUiState("importing");
    setError(null);
    setNotice(null);
    try {
      const result = await runCurrentImportRpc(() =>
        api.importFolderAsLinked({
          libraryId: library.libraryId,
          displayName: undefined,
          // Serpent-316493: null = library root (folder-section link button);
          // a managed folder id hangs the link under that folder.
          parentFolderId,
        }),
      );
      if (!result.ok) {
        if (result.error.code === "CANCELLED") return;
        throw new LibraryOperationError(result.error);
      }
      setNotice(t("toast.linkedFolderCreated", { name: result.value.displayName }));
      // Using the linked-folder feature once dismisses this hint permanently.
      const dismissedHint = withFeatureHintShown(
        featureHintPrefs,
        LINKED_FOLDER_ADD_HINT_KEY,
      );
      setFeatureHintPrefs(dismissedHint);
      saveFeatureHintPreferences(dismissedHint);
      setLinkedFolderHintActive(false);
      // The new linked-folder row is part of the navigation snapshot, not the
      // primary asset page. Wait for that snapshot here so the completed
      // operation never reports success while the sidebar still looks stale.
      await reloadCurrentContent({ blockingNavigation: true });
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      setError(toMessage(caught, t("toast.linkFolderFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function relinkFolder(folderId: string) {
    if (!api || !library) return;
    const startedAt = Date.now();
    setUiState("loading");
    try {
      const result = await api.relinkMissingFolder({
        libraryId: library.libraryId,
        folderId,
      });
      if (!result.ok) {
        if (result.error.code === "CANCELLED") return;
        throw new LibraryOperationError(result.error);
      }
      setNotice(t("toast.linkedFolderRelocated", { name: result.value.displayName }));
      await reloadCurrentContent();
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      setError(toMessage(caught, t("toast.relocateFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function openLinkedRules(folder: LinkedFolderSummary) {
    if (!api || !library) return;
    try {
      const result = await api.getLinkedFolderRules({
        libraryId: library.libraryId,
        folderId: folder.folderId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setLinkedRulesEditor({
        folderId: folder.folderId,
        name: folder.displayName,
        rules: result.value,
      });
    } catch (caught) {
      setError(toMessage(caught, t("toast.readLinkedRulesFailed"), locale));
    }
  }

  async function saveLinkedRules(finalRules: LinkedFolderRule[]) {
    if (!api || !library || !linkedRulesEditor) return;
    setUiState("loading");
    try {
      const result = await api.setLinkedFolderRules({
        libraryId: library.libraryId,
        folderId: linkedRulesEditor.folderId,
        rules: finalRules,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setNotice(
        t("toast.linkedRulesSaved", {
          hidden: result.value.hiddenCount,
          restored: result.value.restoredCount,
        }),
      );
      setLinkedRulesEditor(null);
      await reloadCurrentContent();
    } catch (caught) {
      setError(toMessage(caught, t("toast.saveLinkedRulesFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function convertLinkedToManaged() {
    if (!api || !library || !convertLinkedDialog.folderId) return;
    const dialogState = convertLinkedDialog;
    if (
      !await requestConfirmation(
        t("toast.convertLinkedConfirm", { name: dialogState.name }),
      )
    )
      return;
    if (libraryRef.current?.libraryId !== library.libraryId) return;
    const startedAt = Date.now();
    setUiState("importing");
    try {
      const result = await api.convertLinkedFolderToManaged({
        libraryId: library.libraryId,
        folderId: dialogState.folderId,
        targetFolderId: dialogState.targetFolderId || undefined,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setConvertLinkedDialog({ folderId: "", name: "", targetFolderId: "" });
      setNotice(
        t("toast.convertLinkedDone", { count: result.value.convertedCount }),
      );
      await reloadCurrentContent();
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      setError(toMessage(caught, t("toast.convertLinkedFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function closeLibrary() {
    if (!api) return;
    if (libraryTransitionLock.hasTransitionPending() || !(await confirmLibrarySwitch())) return;
    await libraryTransitionLock(async () => {
      const currentLibrary = libraryRef.current;
      if (!currentLibrary) return;
      beginLibraryTransition();
      setUiState("closing");
      const closeGeneration = markLibraryClosePending(currentLibrary.libraryId);
      let closed = false;
      try {
        await closeAssetPreview(false);
        const result = await api.close({ libraryId: currentLibrary.libraryId });
        clearLibraryClosePending(currentLibrary.libraryId, closeGeneration);
        if (!result.ok) throw new LibraryOperationError(result.error);
        closed = true;
        applyClosedLibraryUi();
        await refreshRecentLibraries(null);
      } catch (caught) {
        clearLibraryClosePending(currentLibrary.libraryId, closeGeneration);
        setError(toMessage(caught, t("toast.closeFailed"), locale));
      } finally {
        setUiState(closed ? "idle" : "ready");
      }
    });
  }

  async function removeLibrary() {
    if (!api) return;
    if (libraryTransitionLock.hasTransitionPending() || !(await confirmLibrarySwitch())) return;
    await libraryTransitionLock(async () => {
      const currentLibrary = libraryRef.current;
      if (!currentLibrary) return;
      beginLibraryTransition();
      const removedName = currentLibrary.displayName;
      const removedPath = currentLibrary.displayPath;
      setUiState("closing");
      const closeGeneration = markLibraryClosePending(currentLibrary.libraryId);
      let removed = false;
      try {
        await closeAssetPreview(false);
        const result = await api.close({ libraryId: currentLibrary.libraryId });
        clearLibraryClosePending(currentLibrary.libraryId, closeGeneration);
        if (!result.ok) throw new LibraryOperationError(result.error);
        const forgotten = await api.forgetRecent({ path: removedPath });
        if (!forgotten.ok) throw new LibraryOperationError(forgotten.error);
        removed = true;
        applyClosedLibraryUi();
        await refreshRecentLibraries(null);
        setNotice(t("toast.libraryRemoved", { name: removedName }));
      } catch (caught) {
        clearLibraryClosePending(currentLibrary.libraryId, closeGeneration);
        setError(toMessage(caught, t("toast.libraryRemoveFailed"), locale));
      } finally {
        setUiState(removed ? "idle" : "ready");
      }
    });
  }

  async function forgetRecentLibrary(libraryPath: string) {
    if (!api) return;
    try {
      const result = await api.forgetRecent({ path: libraryPath });
      if (!result.ok) throw new LibraryOperationError(result.error);
      await refreshRecentLibraries(library?.displayPath ?? null);
      } catch (caught) {
      setError(toMessage(caught, t("toast.libraryRemoveFailed"), locale));
    }
  }

  async function relinkRecentLibrary(libraryPath: string) {
    if (!api) return;
    try {
      const result = await api.relinkRecent({ path: libraryPath });
      if (!result.ok) {
        if (result.error.code === "LIBRARY_NOT_FOUND") {
          setError(t("toast.recentLibraryRelinkInvalid"));
          return;
        }
        throw new LibraryOperationError(result.error);
      }
      setRecentLibraries(
        buildRecentLibraryMenuEntries(
          result.value.libraries,
          library?.displayPath ?? null,
        ),
      );
      if (!result.value.cancelled) {
        setNotice(t("toast.recentLibraryRelinked"));
      }
    } catch (caught) {
      setError(toMessage(caught, t("toast.recentLibraryRelinkInvalid"), locale));
    }
  }

  async function handleChooseBatchLinkedRelinkBaseDir(oldPrefix: string | null) {
    if (!api || !library || batchLinkedRelinkBusy) return;
    const offlineRoots = extractOfflineLinkedRoots(linkedFolders);
    if (offlineRoots.length === 0) return;
    setBatchLinkedRelinkBusy(true);
    try {
      const result = await api.previewBatchRelinkLinkedFolders({
        libraryId: library.libraryId,
        oldPrefix,
        folders: offlineRoots,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      if (!result.value.cancelled) {
        setBatchLinkedRelinkPreview(result.value);
      }
    } catch (caught) {
      setError(toMessage(caught, t("toast.relinkFailed"), locale));
    } finally {
      setBatchLinkedRelinkBusy(false);
    }
  }

  async function handleApplyBatchLinkedRelink() {
    if (!api || !library || !batchLinkedRelinkPreview || batchLinkedRelinkBusy) return;
    const mappings = batchLinkedRelinkPreview.items
      .filter((item) => item.matched)
      .map((item) => ({ folderId: item.folderId, newRootPath: item.candidatePath }));
    if (mappings.length === 0) return;
    setBatchLinkedRelinkBusy(true);
    try {
      const result = await api.applyBatchRelinkLinkedFolders({
        libraryId: library.libraryId,
        mappings,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const { relinkedCount, failedCount } = result.value;
      setBatchLinkedRelinkOpen(false);
      setBatchLinkedRelinkPreview(null);
      if (failedCount > 0) {
        setNotice(
          t("toast.batchLinkedRelinkPartial", {
            relinked: relinkedCount,
            failed: failedCount,
          }),
        );
      } else if (relinkedCount > 0) {
        setNotice(t("toast.batchLinkedRelinkComplete", { count: relinkedCount }));
      }
      await reloadCurrentContent({ navigationPriority: "mutation" });
    } catch (caught) {
      setError(toMessage(caught, t("toast.relinkFailed"), locale));
    } finally {
      setBatchLinkedRelinkBusy(false);
    }
  }

  /**
   * Drop every piece of browse/inspector state that belongs to the previous
   * library before publishing a new library identity. Keeping the old rows
   * until the delayed navigation summary arrives makes the sidebar lie about
   * the active database for one or more paints.
   */
  function clearLibraryScopedView() {
    cancelPendingLibraryReads();
    cancelWorkspaceViewportRestoreRef.current?.();
    cancelWorkspaceViewportRestoreRef.current = null;
    setWorkspaceNavigationPending(false);
    localAssetRemovalGenerationRef.current += 1;
    if (deferredReconcileTimerRef.current !== undefined) {
      window.clearTimeout(deferredReconcileTimerRef.current);
      deferredReconcileTimerRef.current = undefined;
    }
    managedImportTargetFolderIdRef.current = undefined;
    setPluginJobs(null);
    setHiddenPluginJobActivityId(null);
    setFolders([]);
    setLinkedFolders([]);
    setBatchLinkedRelinkOpen(false);
    setBatchLinkedRelinkPreview(null);
    setBatchLinkedRelinkBusy(false);
    setAssets([]);
    setFindSimilarSource(null);
    setBrowseLayout([]);
    setVirtualBrowseLayout(null);
    setLayoutThumbnailArtifacts({ libraryId: "", ids: new Map() });
    setFolderBrowseEntries([]);
    setTrashedFolders([]);
    setTrashBrowseTombstoneId(null);
    setAllAssetCount(0);
    setRootAssetCount(0);
    setAssetScope("all");
    setShowTrash(false);
    setShowTagManagement(false);
    setActivePluginSidebarViewId(null);
    setTrashedAssets([]);
    setTrashedAssetCount(0);
    setTags([]);
    setCollections([]);
    setSmartCollections([]);
    setActiveTagId(null);
    setActiveCollectionId(null);
    setActiveSmartCollectionId(null);
    setSelectedFolderIds([]);
    setSelectedAssetId(undefined);
    setSelectedAssetIds([]);
    setAssetSelectionAnchor(null);
    if (hoveredAssetIdRef.current) {
      clearHoveredAssetId(hoveredAssetIdRef.current);
    }
    setAssetMetadata(null);
    setVersionConflict(false);
    setDescriptionIsAi(false);
    setAiContent(null);
    metadataByAssetRef.current.clear();
    metadataConflictAssetIdsRef.current.clear();
    setSearchTotal(null);
    setSearchOffset(0);
    setSearchSnippets(new Map());
    setThumbnailFailures(new Map());
    setOperationHistory(null);
    setCollectionEditor(null);
    setFolderCoverPicker(null);
    setCustomCoverPickerAssetId(null);
    folderNavigationCoversRef.current = [];
    setFolderNavigationCovers([]);
    setFolderCustomCoverIds(new Set());
    setInlineCollectionRename(null);
    setRenameTarget(null);
    setShowCollectionInput(false);
    setCollectionInputValue("");
    setNewCollectionParentId(null);
    setRestoreDialog(null);
    setMoveDialog(null);
    setImageSequenceDialog(null);
    setImageSequenceImportOffer(null);
    setImageSequenceImportError(null);
    setBatchRelinkPreview(null);
    resetBrowsePagination();
    workspaceHistoryReplayEpochRef.current += 1;
    resetWorkspaceTabs();
  }

  function applyClosedLibraryUi() {
    cancelPendingLibraryReads();
    libraryViewSessionRef.current = advanceLibraryViewSession(
      libraryViewSessionRef.current,
      null,
    );
    clearLibraryScopedView();
    libraryRef.current = null;
    setLibrary(null);
    api?.setActiveContext(null);
  }

  function requestDeleteLibraryFromDisk() {
    if (!library) return;
    void confirmDeleteLibraryFromDisk();
  }

  async function confirmDeleteLibraryFromDisk() {
    if (!api) return;
    if (libraryTransitionLock.hasTransitionPending() || !(await confirmLibrarySwitch())) return;
    await libraryTransitionLock(async () => {
      const currentLibrary = libraryRef.current;
      if (!currentLibrary) return;
      beginLibraryTransition();
      const deletedName = currentLibrary.displayName;
      const openLibrary = currentLibrary;
      const openScope = assetScope;
      const startedAt = Date.now();
      setUiState("closing");
      setLibraryLoading({ name: deletedName, operation: "deleting" });
      const closeGeneration = markLibraryClosePending(openLibrary.libraryId);
      let toreDown = false;
      try {
      await closeAssetPreview(false);
      // Serpent-dfgg: Chromium keeps serpent:// thumbnail/source files mapped
      // until <img> unmounts. Drop the browse canvas before asking the Worker
      // to rm the library root, then wait one paint so handles actually close.
      flushSync(() => {
        setAssets([]);
        setFindSimilarSource(null);
        setSelectedAssetIds([]);
        setSelectedAssetId(undefined);
        setHoveredAssetId(null);
        resetBrowsePagination();
      });
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      });
      if (IS_WINDOWS_PLATFORM) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 120);
        });
      }
      const result = await api.deleteLibraryFromDisk({
        libraryId: openLibrary.libraryId,
      });
      clearLibraryClosePending(openLibrary.libraryId, closeGeneration);
      if (!result.ok) throw new LibraryOperationError(result.error);
      toreDown = true;
      applyClosedLibraryUi();
      await refreshRecentLibraries(null);
      // Serpent-65d837: the library root is gone but a `.del-*` aside may still
      // be draining; never let the user believe the disk is fully clean.
      if (result.ok && result.value.pendingCleanup) {
        setNotice(t("toast.libraryDeletedCleanupPending", { name: deletedName }));
      } else {
        setNotice(t("toast.libraryDeletedFromDisk", { name: deletedName }));
      }
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      clearLibraryClosePending(openLibrary.libraryId, closeGeneration);
      // Serpent-qgm1: a failed disk deletion must NOT masquerade as success.
      // The worker reopens a still-valid library; a half-deleted tree comes
      // back as LIBRARY_NOT_FOUND and the UI must close.
      const cancelled =
        caught instanceof LibraryOperationError && caught.code === "CANCELLED";
      const gone =
        caught instanceof LibraryOperationError &&
        (caught.code === "LIBRARY_NOT_FOUND" || caught.code === "NOT_A_LIBRARY");
      if (cancelled) {
        // 用户在确认窗点了取消：信息提示，不是失败。
        setNotice(t(userCancellationNoticeKey("libraryDelete")));
      }
      if (!cancelled) {
        playTaskCompletionSound(startedAt);
        setError(toMessage(caught, t("toast.libraryDeleteFailed"), locale));
      }
      if (gone) {
        toreDown = true;
        applyClosedLibraryUi();
        await refreshRecentLibraries(null);
      } else {
        try {
          await loadContent(openLibrary, openScope, { refreshSidebar: true });
        } catch {
          toreDown = true;
          applyClosedLibraryUi();
        }
        void refreshRecentLibraries(openLibrary.displayPath);
      }
      } finally {
        setLibraryLoading(null);
        setUiState(toreDown ? "idle" : "ready");
      }
    });
  }

  async function requestRestoreTrashedAssets(assetIds: string[]) {
    if (!api || !library) return;
    try {
      const preview = await api.previewRestoreAssets({
        libraryId: library.libraryId,
        assetIds,
      });
      if (!preview.ok) throw new LibraryOperationError(preview.error);
      if (shouldOpenTrashRestoreDialog(preview.value.hasNameConflicts)) {
        setRestoreDialog({
          assetIds,
          target: "original",
          conflictStrategy: "keep-both",
        });
        return;
      }
      await restoreTrashedAssets(silentTrashRestoreRequest(assetIds));
    } catch (caught) {
      setError(toMessage(caught, t("toast.restoreFailed"), locale));
    }
  }

  // --- Trash operations ---

  async function restoreTrashedAssets(payload?: TrashRestoreRequest) {
    const request = payload ?? restoreDialog;
    if (!api || !library || !request) return;
    const { assetIds, target, conflictStrategy } = request;
    setRestoreDialog(null);
    setUiState("loading");
    try {
      const result = await api.restoreAssets({
        libraryId: library.libraryId,
        assetIds,
        ...(target === "original"
          ? {}
          : { targetFolderId: target === "root" ? null : target }),
        conflictStrategy,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const skippedCount = assetIds.length - result.value.restoredCount;
      setNotice(
        t("toast.restoredCount", { count: result.value.restoredCount }) +
          (skippedCount
            ? t("toast.conflictAssetsSkippedSuffix", { count: skippedCount })
            : "") +
          t("common.sentenceEnd"),
        result.value.historyEntryId,
      );
      clearAssetSelection();
      await refreshCollectionSummaries();
      if (showTrash) {
        await loadContent(library, "all", { trashMode: true });
      } else {
        await reloadCurrentContent();
      }
    } catch (caught) {
      setError(toMessage(caught, t("toast.restoreFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function restoreTrashedManagedFolder(
    tombstoneId: string,
    name: string,
  ) {
    if (!api || !library) return;
    closeContextMenu();
    setUiState("loading");
    try {
      const result = await api.restoreTrashedManagedFolder({
        libraryId: library.libraryId,
        tombstoneId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setNotice(
        t("toast.restoreTrashedFolderDone", {
          name,
          folders: result.value.restoredFolderCount,
          assets: result.value.restoredAssetCount,
        }) + t("common.sentenceEnd"),
        result.value.historyEntryId,
      );
      clearAssetSelection();
      await refreshCollectionSummaries();
      await loadContent(library, "all", { trashMode: true });
    } catch (caught) {
      setError(toMessage(caught, t("toast.restoreTrashedFolderFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function moveManagedAssets() {
    if (!api || !library || !moveDialog) return;
    const { assetIds, folderIds, targetFolderId, conflictStrategy } = moveDialog;
    setMoveDialog(null);
    setUiState("loading");
    try {
      let movedAssetIds: string[] = [];
      let movedAssetCount = 0;
      if (assetIds.length > 0) {
        const result = await api.moveAssets({
          libraryId: library.libraryId,
          assetIds,
          targetFolderId,
          conflictStrategy,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        movedAssetIds = result.value.assets.map((asset) => asset.assetId);
        movedAssetCount = result.value.movedCount;
        setNotice(
          t("toast.movedCountDetail", { count: result.value.movedCount }) +
            (result.value.skippedCount
              ? t("toast.skippedSuffix", { count: result.value.skippedCount })
              : "") +
            t("common.sentenceEnd"),
          result.value.historyEntryId,
        );
      }
      if (folderIds.length > 0) {
        const folderResult = await api.moveFolders({
          libraryId: library.libraryId,
          folderIds,
          targetParentFolderId: targetFolderId,
          conflictStrategy:
            conflictStrategy === "replace" ? "keep-both" : conflictStrategy,
        });
        if (!folderResult.ok) throw new LibraryOperationError(folderResult.error);
        if (assetIds.length === 0) {
          if (folderResult.value.skippedCount > 0) {
            setNotice(
              t("toast.folderMoveSkipped", {
                moved: folderResult.value.movedCount,
                skipped: folderResult.value.skippedCount,
              }),
              folderResult.value.historyEntryId,
            );
          } else {
            setNotice(
              t("toast.folderMoveDone", {
                count: folderResult.value.movedCount,
              }),
              folderResult.value.historyEntryId,
            );
          }
        }
      }
      clearAssetSelection();
      const projectedLocally =
        folderIds.length === 0
        && movedAssetIds.length > 0
        && applyLocalMoveOut(targetFolderId, movedAssetIds, movedAssetCount, conflictStrategy);
      if (!projectedLocally) {
        await reloadCurrentContent({ navigationPriority: "mutation" });
      }
    } catch (caught) {
      setError(toMessage(caught, t("toast.moveFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  function requestManagedFolderMoveToLinked(input: {
    folderId: string;
    linkedFolderId: string;
    relativePath: string;
    targetName: string;
  }) {
    const folder = folders.find((entry) => entry.folderId === input.folderId);
    if (!folder) {
      setError(t("toast.folderMoveFailed"));
      return;
    }
    const { assetCount } = managedFolderSubtree(input.folderId, folders);
    setManagedFolderToLinkedMove({
      ...input,
      folderName: folder.name,
      assetCount,
      submitting: false,
    });
  }

  async function confirmManagedFolderMoveToLinked() {
    if (!api || !library || !managedFolderToLinkedMove || managedFolderToLinkedMove.submitting) return;
    const move = managedFolderToLinkedMove;
    const { folderIds: descendants } = managedFolderSubtree(move.folderId, folders);
    setManagedFolderToLinkedMove((current) => current ? { ...current, submitting: true } : current);
    setUiState("loading");
    try {
      const result = await api.moveManagedFolderToLinked({
        libraryId: library.libraryId,
        folderId: move.folderId,
        linkedFolderId: move.linkedFolderId,
        relativePath: move.relativePath,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setManagedFolderToLinkedMove(null);
      setNotice(t("toast.managedFolderMovedToLinked", {
        count: result.value.movedAssetCount,
        target: move.targetName,
      }));
      setSelectedFolderIds((current) => current.filter((folderId) => !descendants.has(folderId)));
      setFolderBrowseRefreshToken((token) => token + 1);
      if (typeof assetScope === "string" && descendants.has(assetScope)) {
        await chooseFolder("root", { refreshSidebar: true });
      } else {
        await reloadCurrentContent({ blockingNavigation: false });
      }
    } catch (caught) {
      setManagedFolderToLinkedMove(null);
      setError(toMessage(caught, t("toast.folderMoveFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  const restoreBrowseSelection = useCallback((selection: readonly string[]) => {
    const restored = [...selection];
    selectedAssetIdsRef.current = restored;
    setSelectedAssetIds(restored);
    setSelectedAssetId(restored.at(-1));
    setAssetSelectionAnchor(restored[0] ?? null);
    const firstAssetId = restored[0];
    if (!firstAssetId) return;

    const index = virtualBrowseLayout?.indexByAssetId.get(firstAssetId)
      ?? browseLayout.findIndex((entry) => entry.assetId === firstAssetId);
    const scrollFirstSelectedCard = () => {
      window.requestAnimationFrame(() => {
        workspaceCanvasRef.current
          ?.querySelector<HTMLElement>(`.asset-card[data-asset-id="${CSS.escape(firstAssetId)}"]`)
          ?.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    };
    if (index >= 0) {
      void ensureBrowseVisibleIndices([index]).then(
        scrollFirstSelectedCard,
        scrollFirstSelectedCard,
      );
    } else {
      scrollFirstSelectedCard();
    }
  }, [
    browseLayout,
    ensureBrowseVisibleIndices,
    setAssetSelectionAnchor,
    setSelectedAssetId,
    setSelectedAssetIds,
    virtualBrowseLayout,
  ]);

  const undoLastFileOp = useCallback(async (expectedHistoryEntryId?: string) => {
    if (isEditableTextTarget(document.activeElement)) {
      document.execCommand("undo");
      return;
    }
    if (!expectedHistoryEntryId && !busy) {
      const selectionUndo = undoBrowseSelection(
        browseSelectionHistory,
        operationHistory?.undoTop?.historyEntryId ?? null,
      );
      if (selectionUndo.selection !== null) {
        setBrowseInteractionSession((current) =>
          current.scopeKey === browseSelectionScopeKey
            ? { ...current, selectionHistory: selectionUndo.state }
            : current,
        );
        restoreBrowseSelection(selectionUndo.selection);
        return;
      }
    }
    if (!api || !library) return;
    let current = operationHistory?.undoTop ?? null;
    if (!expectedHistoryEntryId) {
      const freshHistory = await api.getOperationHistoryStatus({
        libraryId: library.libraryId,
      });
      if (freshHistory.ok) {
        setOperationHistory(freshHistory.value);
        current = freshHistory.value.undoTop;
      }
    }
    const historyEntryId = expectedHistoryEntryId ?? current?.historyEntryId;
    if (!historyEntryId) return;
    setUiState("loading");
    try {
      const result = await api.undoOperationHistory({
        libraryId: library.libraryId,
        expectedHistoryEntryId: historyEntryId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setOperationHistory(result.value);
      setNotice(
        t("toast.historyUndoDone", { count: current?.affectedCount ?? 1 }),
      );
      await reloadCurrentContentRef.current();
    } catch (caught) {
      setError(toMessage(caught, t("toast.historyUndoFailed"), locale));
      await refreshOperationHistory();
    } finally {
      setUiState("ready");
    }
  }, [
    api,
    busy,
    browseSelectionHistory,
    browseSelectionScopeKey,
    library,
    locale,
    operationHistory,
    refreshOperationHistory,
    restoreBrowseSelection,
    setError,
    setNotice,
    t,
  ]);

  const undoImportedAssets = useCallback(async (undoToken: string) => {
    if (!api || !library || undoingImportTokensRef.current.has(undoToken)) return;
    undoingImportTokensRef.current.add(undoToken);
    setUiState("loading");
    try {
      const result = await api.undoImport({
        libraryId: library.libraryId,
        undoToken,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      dismissImportUndoToken(undoToken);
      setFolderBrowseRefreshToken((token) => token + 1);
      await reloadCurrentContentRef.current();
      setNotice(t("toast.importUndoDone", { count: result.value.deletedCount }));
    } catch (caught) {
      setError(toMessage(caught, t("toast.importUndoFailed"), locale));
    } finally {
      undoingImportTokensRef.current.delete(undoToken);
      setUiState("ready");
    }
  }, [api, dismissImportUndoToken, library, locale, setError, setNotice, setUiState, t]);

  const redoLastOperation = useCallback(async () => {
    if (isEditableTextTarget(document.activeElement)) {
      document.execCommand("redo");
      return;
    }
    if (!busy) {
      const selectionRedo = redoBrowseSelection(
        browseSelectionHistory,
        operationHistory?.undoTop?.historyEntryId ?? null,
      );
      if (selectionRedo.selection !== null) {
        setBrowseInteractionSession((current) =>
          current.scopeKey === browseSelectionScopeKey
            ? { ...current, selectionHistory: selectionRedo.state }
            : current,
        );
        restoreBrowseSelection(selectionRedo.selection);
        return;
      }
    }
    if (!api || !library) return;
    const current = operationHistory?.redoTop;
    if (!current) return;
    setUiState("loading");
    try {
      const result = await api.redoOperationHistory({
        libraryId: library.libraryId,
        expectedHistoryEntryId: current.historyEntryId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setOperationHistory(result.value);
      setNotice(t("toast.historyRedoDone", { count: current.affectedCount }));
      await reloadCurrentContentRef.current();
    } catch (caught) {
      setError(toMessage(caught, t("toast.historyRedoFailed"), locale));
      await refreshOperationHistory();
    } finally {
      setUiState("ready");
    }
  }, [
    api,
    busy,
    browseSelectionHistory,
    browseSelectionScopeKey,
    library,
    locale,
    operationHistory,
    refreshOperationHistory,
    restoreBrowseSelection,
    setError,
    setNotice,
    t,
  ]);

  async function deletePermanentFromTrash(assetIds: string[]): Promise<boolean> {
    if (!api || !library || assetIds.length === 0) return false;
    const startedAt = Date.now();
    setUiState("loading");
    try {
      const result = await api.deleteAssetsPermanent({
        libraryId: library.libraryId,
        assetIds,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      let msg = t("toast.permanentDeleted", {
        count: result.value.deletedCount,
      });
      msg = appendSemanticCleanupNotice(msg, result.value.semanticCleanupPending === true,
        t("toast.semanticCleanupPending"));
      if (result.value.skippedCount > 0) {
        const skippedNames = new Map(
          trashedAssets.map((asset) => [asset.assetId, asset.displayName]),
        );
        msg += t("toast.permanentDeleteSkipped", {
          count: result.value.skippedCount,
          reasons: result.value.skippedReasons
            .map(({ assetId, reason }) =>
              t("toast.permanentDeleteItem", {
                name: skippedNames.get(assetId) ?? t("toast.selectedAsset"),
                reason: translateForLocale(locale, `error.reason.${reason}`),
              }),
            )
            .join("；"),
        });
      }
      setNotice(msg);
      clearAssetSelection();
      applyLocalAssetRemoval(assetIds, {
        removedCount: result.value.deletedCount,
      });
      playTaskCompletionSound(startedAt);
      return true;
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      if (isUserCancellation(caught)) {
        setNotice(t(userCancellationNoticeKey("permanentDelete")));
        return false;
      }
      setError(toMessage(caught, t("toast.permanentDeleteFailed"), locale));
      return false;
    } finally {
      setUiState("ready");
    }
  }

  function requestAssetDiskDelete(
    assetIds: string[],
    locationKind?: "managed" | "linked" | "mixed",
  ) {
    if (assetIds.length === 0) return;
    void deleteManagedAssetsFromDiskAfterClosingPreview(assetIds, locationKind);
  }

  /**
   * 2026-09-15：主进程弹「确认危险操作」时需要按操作本身的语义写文案——链接资产的
   * 源文件会被永久删除（不再送系统回收站），必须点明，不能沿用托管资产的通用说法。
   * 渲染层知道当前列表的 locationKind，主进程没有数据库访问，因此这里只作为「文案
   * 提示」随请求下发；真正的删除分流仍由 Worker 依 assets.location_kind 决定。
   */
  function assetSelectionLocationKind(
    assetIds: string[],
  ): "managed" | "linked" | "mixed" {
    const byId = new Map(assets.map((asset) => [asset.assetId, asset]));
    let linked = 0;
    for (const assetId of assetIds) {
      if (byId.get(assetId)?.locationKind === "linked") linked += 1;
    }
    if (linked === 0) return "managed";
    return linked === assetIds.length ? "linked" : "mixed";
  }

  async function setIgnoreState(input: {
    locationKind: "managed" | "linked";
    linkedFolderId?: string | null;
    relativePath: string;
    pathKind: "asset" | "folder" | "extension";
    ignored: boolean;
    name: string;
  }) {
    if (!api || !library) return;
    try {
      const result = await api.setIgnore({
        libraryId: library.libraryId,
        locationKind: input.locationKind,
        linkedFolderId: input.linkedFolderId,
        relativePath: input.relativePath,
        pathKind: input.pathKind,
        ignored: input.ignored,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      await reloadCurrentContent();
      if (input.ignored && input.pathKind === "extension") {
        setNotice(t("toast.ignoreExtensionUpdated", { extension: input.relativePath }));
        return;
      }
      setNotice(t("toast.ignoreUpdated", {
        action: input.ignored
          ? input.pathKind === "folder"
            ? t("menu.ignoreFolder")
            : t("menu.ignore")
          : t("menu.unignore"),
        name: input.name,
      }));
    } catch (caught) {
      setError(toMessage(caught, t("toast.ignoreFailed"), locale));
    }
  }

  async function deleteManagedAssetsFromDiskAfterClosingPreview(
    assetIds: string[],
    locationKind?: "managed" | "linked" | "mixed",
  ) {
    await releaseAssetPreviewsBeforeDiskDelete();
    await deleteManagedAssetsFromDisk(assetIds, locationKind);
  }

  /**
   * Chromium can keep a source stream open for a card hover/selection even
   * after the full viewer closes.  Clear every source-backed card first and
   * give React two frames to unmount the media elements before Windows sees
   * the filesystem delete request.
   */
  async function releaseAssetPreviewsBeforeDiskDelete() {
    await closeAssetPreview(false);
    clearAssetSelection();
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    });
  }

  function requestSelectionDiskDelete(
    assetIds: string[],
    folderIds: readonly string[],
  ) {
    const folderIdList = [...folderIds];
    const locationKind = assetSelectionLocationKind(assetIds);
    if (folderIdList.length === 0) {
      requestAssetDiskDelete(assetIds, locationKind);
      return;
    }
    if (assetIds.length === 0 && folderIdList.length === 1) {
      const folderId = folderIdList[0]!;
      const name =
        folderBrowseEntries.find((entry) => entry.folderId === folderId)
          ?.name ??
        folders.find((folder) => folder.folderId === folderId)?.name ??
        folderId;
      openDiskDelete({ kind: "managed", folderId, name });
      return;
    }
    void executeSelectionDiskDelete(assetIds, folderIdList, locationKind);
  }

  async function executeSelectionDiskDelete(
    assetIds: string[],
    folderIds: readonly string[],
    locationKind: "managed" | "linked" | "mixed" = "managed",
  ) {
    if (!api || !library) return;
    if (assetIds.length === 0 && folderIds.length === 0) return;
    const startedAt = Date.now();
    await releaseAssetPreviewsBeforeDiskDelete();
    setUiState("loading");
    try {
      let deletedAssets = 0;
      let deletedFolders = 0;
      let semanticCleanupPending = false;
      if (assetIds.length > 0) {
        const result = await api.deleteAssetsFromDisk({
          libraryId: library.libraryId,
          assetIds,
          locationKind,
        });
        if (!result.ok) {
          if (result.error.code === "CANCELLED") {
            setNotice(t("toast.diskDeleteCancelled"));
            await reloadCurrentContent({ blockingNavigation: false });
            return;
          }
          throw new LibraryOperationError(result.error);
        }
        deletedAssets = result.value.deletedCount;
        semanticCleanupPending = result.value.semanticCleanupPending === true;
        const collectionResult = await api.listCollections({
          libraryId: library.libraryId,
        });
        if (collectionResult.ok) setCollections(collectionResult.value);
      }
      for (const folderId of folderIds) {
        const result = await api.deleteFolderFromDisk({
          libraryId: library.libraryId,
          folderId,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        deletedFolders += 1;
        deletedAssets += result.value.deletedAssetCount;
      }
      setNotice(
        appendSemanticCleanupNotice(t("toast.selectionDeletedFromDisk", {
          folders: deletedFolders,
          assets: deletedAssets,
        }), semanticCleanupPending, t("toast.semanticCleanupPending")),
      );
      clearAssetSelection();
      applyLocalAssetRemoval(assetIds, { removedCount: deletedAssets });
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      if (caught instanceof LibraryOperationError && caught.code === "CANCELLED") {
        setNotice(t("toast.diskDeleteCancelled"));
        await reloadCurrentContent({ blockingNavigation: false });
        return;
      }
      setError(toMessage(caught, t("toast.folderDeleteFromDiskFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function trashMixedSelection(
    assetIds: string[],
    folderIds: readonly string[] = [],
  ) {
    if (!api || !library) return;
    if (assetIds.length === 0 && folderIds.length === 0) return;
    const startedAt = Date.now();

    // 2026-09-15 用户决定：链接资产与链接文件夹不再有「移入回收站」（旧实现会逐个
    // 文件送进系统回收站：实测 126 ms/文件，1.5 万文件约 31 分钟且独占调度器）。
    // 链接项的唯一删除动作是「强制从硬盘删除」，这里只处理托管项。
    const assetById = new Map(assets.map((asset) => [asset.assetId, asset]));
    const managedAssetIds = assetIds.filter(
      (assetId) => assetById.get(assetId)?.locationKind !== "linked",
    );
    const managedFolderIds = folderIds.filter(
      (folderId) =>
        !parseLinkedVirtualFolderId(folderId)
        && !linkedFolders.some((folder) => folder.folderId === folderId),
    );
    if (managedAssetIds.length === 0 && managedFolderIds.length === 0) {
      return;
    }
    if (managedFolderIds.length === 0) {
      await trashManagedAssets(managedAssetIds);
      return;
    }
    setUiState("loading");
    try {
      let trashedAssets = 0;
      let trashedFolders = 0;
      let historyEntryId: string | undefined;
      if (managedAssetIds.length === 0 && managedFolderIds.length === 1) {
        const result = await api.trashFolder({
          libraryId: library.libraryId,
          folderId: managedFolderIds[0]!,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        trashedFolders = 1;
        trashedAssets = result.value.trashedAssetCount;
        historyEntryId = result.value.historyEntryId;
      } else {
        const result = await api.trashSelection({
          libraryId: library.libraryId,
          assetIds: managedAssetIds,
          folderIds: [...managedFolderIds],
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        trashedAssets = result.value.trashedAssetCount;
        trashedFolders = result.value.trashedFolderCount;
        historyEntryId = result.value.historyEntryId;
      }
      if (managedAssetIds.length > 0) {
        const collectionResult = await api.listCollections({
          libraryId: library.libraryId,
        });
        if (collectionResult.ok) setCollections(collectionResult.value);
      }
      setNotice(
        t("toast.selectionTrashed", {
          folders: trashedFolders,
          assets: trashedAssets,
        }),
        historyEntryId,
      );
      clearAssetSelection();
      if (
        isBrowseScopeAffectedByFolderTrash(assetScope, managedFolderIds, folders)
      ) {
        await chooseFolder("root");
      } else {
        await reloadCurrentContent();
      }
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      setError(toMessage(caught, t("toast.batchDeleteFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function emptyTrash() {
    if (!api || !library) return;
    const startedAt = Date.now();
    setUiState("loading");
    try {
      const result = await api.purgeTrash({ libraryId: library.libraryId });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const failureReasons = [
        ...new Set(
          result.value.failures.map(({ reason }) =>
            translateForLocale(locale, `error.reason.${reason}`),
          ),
        ),
      ];
      setNotice(
        t("toast.emptyTrashDone", { count: result.value.purgedCount }) +
          (result.value.skippedCount > 0
            ? t("toast.emptyTrashSkipped", {
                count: result.value.skippedCount,
                reasons: failureReasons.join("；"),
              })
            : "") +
          appendSemanticCleanupNotice("", result.value.semanticCleanupPending === true,
            t("toast.semanticCleanupPending")) +
          t("common.sentenceEnd"),
      );
      await loadContent(library, "all", { trashMode: true });
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      if (isUserCancellation(caught)) {
        setNotice(t(userCancellationNoticeKey("emptyTrash")));
        return;
      }
      setError(toMessage(caught, t("toast.emptyTrashFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  // --- Relink operations ---

  async function relinkMissingAsset(assetId = selectedAssetId) {
    if (!api || !library || !assetId) return;
    setUiState("loading");
    try {
      const result = await api.relinkAsset({
        libraryId: library.libraryId,
        assetId,
      });
      if (!result.ok) {
        if (result.error.code === "CANCELLED") return;
        throw new LibraryOperationError(result.error);
      }
      setAssets((current) =>
        mergeAssetSummaries(current, [result.value.asset]),
      );
      setNotice(t("toast.relinkSuccess"));
      await reloadCurrentContent();

      const preview = await api.relinkBatchPreviewAtRoot({
        libraryId: library.libraryId,
        newRootPath: result.value.batchFollowUpRoot,
        keepMetadata: batchRelinkKeepMetadata,
      });
      if (!preview.ok) {
        if (preview.error.code === "CANCELLED") return;
        throw new LibraryOperationError(preview.error);
      }
      if (preview.value.matchedCount > 0) {
        setBatchRelinkPreview({
          preview: preview.value,
          priorRestoredCount: 1,
          priorRestoredExamples: [
            {
              relativeFilePath: formatRelinkExamplePath(
                result.value.asset.relativeFilePath,
              ),
              matched: true,
            },
          ],
        });
      }
    } catch (caught) {
      setError(toMessage(caught, t("toast.relinkFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function startBatchRelink() {
    if (!api || !library) return;
    setUiState("loading");
    try {
      const result = await api.relinkBatchPreview({
        libraryId: library.libraryId,
        keepMetadata: batchRelinkKeepMetadata,
      });
      if (!result.ok) {
        if (result.error.code === "CANCELLED") return;
        throw new LibraryOperationError(result.error);
      }
      setBatchRelinkPreview({
        preview: result.value,
        priorRestoredCount: 0,
        priorRestoredExamples: [],
      });
    } catch (caught) {
      setError(toMessage(caught, t("toast.batchRelinkPreviewFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  async function applyBatchRelink() {
    if (!api || !library || !batchRelinkPreview) return;
    const startedAt = Date.now();
    setUiState("loading");
    try {
      const result = await api.relinkBatchApply({
        libraryId: library.libraryId,
        previewId: batchRelinkPreview.preview.previewId,
        keepMetadata: batchRelinkKeepMetadata,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      const priorRestoredCount = batchRelinkPreview.priorRestoredCount;
      setBatchRelinkPreview(null);
      setAssets((current) =>
        mergeAssetSummaries(current, result.value.assets),
      );
      const refresh = await api.refreshAssets({
        libraryId: library.libraryId,
      });
      if (refresh.ok) {
        setAssets((current) =>
          mergeAssetSummaries(current, refresh.value.assets),
        );
      }
      await reloadCurrentContent();
      setNotice(
        t("toast.batchRelinkDone", {
          restored: result.value.restoredCount + priorRestoredCount,
          missing: result.value.unchangedMissingCount,
        }),
      );
      playTaskCompletionSound(startedAt);
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      setBatchRelinkPreview(null);
      setError(toMessage(caught, t("toast.batchRelinkFailed"), locale));
    } finally {
      setUiState("ready");
    }
  }

  const cancelBatchRelink = useCallback(async () => {
    if (!api || !library || !batchRelinkPreview) return;
    const previewId = batchRelinkPreview.preview.previewId;
    setBatchRelinkPreview(null);
    try {
      const result = await api.cancelRelinkBatch({
        libraryId: library.libraryId,
        previewId,
      });
      if (!result.ok && result.error.code !== "CANCELLED") {
        throw new LibraryOperationError(result.error);
      }
    } catch (caught) {
      setError(toMessage(caught, t("toast.cancelBatchRelinkFailed"), locale));
    }
  }, [api, batchRelinkPreview, library, locale, setError, t]);

  // --- Export / Import operations ---

  async function exportLibrary(format: "folder" | "zip", includeLinkedContent: boolean) {
    if (!api || !library) return;
    exportStartedAtRef.current = Date.now();
    setExportDialogOpen(false);
    try {
      const result = await api.exportLibrary({
        libraryId: library.libraryId,
        libraryName: library.displayName,
        includeLinkedContent,
        format,
      });
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          // Serpent-tye: folder/save dialog cancel must clear the optimistic strip.
          setExportProgress(null);
          exportStartedAtRef.current = null;
          setNotice(t("toast.exportCancelled"));
        } else {
          throw new LibraryOperationError(result.error);
        }
      }
    } catch (caught) {
      const startedAt = exportStartedAtRef.current;
      exportStartedAtRef.current = null;
      setExportProgress(null);
      if (startedAt !== null) playTaskCompletionSound(startedAt);
      setError(toMessage(caught, t("toast.exportFailed"), locale));
    } finally {
      setTimeout(() => {
        setExportProgress((prev) => {
          if (
            !prev ||
            prev.phase === "complete" ||
            prev.phase === "cancelled" ||
            prev.phase === "failed"
          ) {
            return null;
          }
          // Still running after the dialog returned — keep showing until events settle.
          return prev;
        });
      }, 4000);
    }
  }

  async function cancelExport() {
    if (!api || !exportProgress?.exportId) return;
    try {
      const result = await api.cancelLibraryExport({
        exportId: exportProgress.exportId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setNotice(t("toast.cancellingExport"));
      exportStartedAtRef.current = null;
    } catch (caught) {
      setError(toMessage(caught, t("toast.cancelExportFailed"), locale));
    }
  }

  async function cancelDiskDelete() {
    if (!api || !deleteProgress?.operationId) return;
    try {
      const result = await api.cancelDiskDelete({
        operationId: deleteProgress.operationId,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
      setNotice(t("toast.cancellingDiskDelete"));
    } catch (caught) {
      setError(toMessage(caught, t("toast.cancelDiskDeleteFailed"), locale));
    }
  }

  async function cancelImport(mode: "abandon" | "stop" = "abandon") {
    if (!api) return;
    if (conflicts) {
      await abandonConflicts();
      importInterruptRef.current = null;
      setImportInterrupt(null);
      setImportProgress(null);
      return;
    }
    if (imageSequenceImportOffer) {
      setImageSequenceImportOffer(null);
      setImageSequenceImportError(null);
      importInterruptRef.current = null;
      setImportInterrupt(null);
      setImportProgress(null);
      return;
    }
    if (!importProgress?.importId) {
      importInterruptRef.current = null;
      setImportInterrupt(null);
      setImportProgress(null);
      setLibraryTransferKind("import");
      setLibraryTransferName("");
      return;
    }
    const current = importInterruptRef.current;
    if (current === "abandon") return;
    if (current === "stop" && mode === "stop") return;
    const firstRequest = current === null;
    importInterruptRef.current = mode;
    setImportInterrupt(mode);
    if (firstRequest || mode === "abandon") {
      setNotice(
        t(mode === "stop" ? "toast.stoppingImport" : "toast.cancellingImport"),
      );
    }
    const importId = importProgress.importId;
    try {
      const result = await api.cancelLibraryImport({
        importId,
        mode,
      });
      if (!result.ok) throw new LibraryOperationError(result.error);
    } catch (caught) {
      const code = caught instanceof LibraryOperationError ? caught.code : "";
      if (
        shouldSuppressImportContinueError({
          code,
          importId,
          completedImportId: completedImportIdRef.current,
          isInFlightRequest: true,
        })
      ) {
        importInterruptRef.current = null;
        setImportInterrupt(null);
        setImportProgress(null);
        setLibraryTransferKind("import");
        return;
      }
      setError(toMessage(caught, t("toast.cancelImportFailed"), locale));
      importInterruptRef.current = null;
      setImportInterrupt(null);
    }
  }

  async function startImport() {
    if (!api) return;
    try {
      const result = await runCurrentImportRpc(() => api.importLibrary());
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          setImportProgress(null);
          return;
        }
        throw new LibraryOperationError(result.error);
      }
      setImportValidated(result.value);
      setImportProgress(null);
    } catch (caught) {
      showBlockingError(
        t("dialog.blockingError.importValidateFailed"),
        toMessage(caught, t("toast.importValidateFailed"), locale),
      );
      setImportProgress(null);
    }
  }

  async function startImportZip() {
    if (!api) return;
    const startedAt = Date.now();
    try {
      const result = await runCurrentImportRpc(() => api.importLibraryZip());
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          setImportProgress(null);
          setNotice(t("toast.importCancelled"));
          return;
        }
        throw new LibraryOperationError(result.error);
      }
      setImportProgress(null);
      if (await activateImportedLibrary(result.value)) {
        playTaskCompletionSound(startedAt);
      }
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      showBlockingError(
        t("dialog.blockingError.libraryImportFailed"),
        toMessage(caught, t("toast.zipImportFailed"), locale),
      );
      setImportProgress(null);
    }
  }

  async function activateImportedLibrary(imported: { libraryId: string }): Promise<boolean> {
    if (!api) {
      throw new Error(t("toast.bridgeUnavailable"));
    }
    // The zip import itself is a tracked write. If the user requested a
    // library transition while it was running, do not let its late
    // activation overwrite the library the user chose next.
    if (libraryTransitionLock.hasTransitionPending() || !(await confirmLibrarySwitch())) {
      return false;
    }
    let activated = false;
    await libraryTransitionLock(async () => {
      try {
        setLibraryLoading({ name: null });
        const openResult = await api.listOpen();
        if (!openResult.ok) throw new LibraryOperationError(openResult.error);
        const summary =
          openResult.value.find((entry) => entry.libraryId === imported.libraryId) ??
          null;
        if (!summary) {
          throw new Error(t("toast.importFailed"));
        }
        const previousLibraryId = libraryRef.current?.libraryId;
        beginLibraryTransition();
        await closeAssetPreview(false);
        clearLibraryScopedView();
        libraryRef.current = summary;
        activateLibraryView(summary.libraryId);
        setLibrary(summary);
        setLibraryLoading({ name: summary.displayName });
        clearDiscoveryControls();
        api.setActiveContext(summary.libraryId);
        const firstPagePromise = loadContent(summary, "all", {
          navigationPriority: "library-switch",
          blockingLibraryLoad: true,
        });
        const previousLibraryWillClose =
          previousLibraryId !== undefined &&
          previousLibraryId !== summary.libraryId;
        const previousCloseGeneration = previousLibraryWillClose
          ? markLibraryClosePending(previousLibraryId!)
          : undefined;
        const previousClosePromise = previousLibraryWillClose
          ? api.close({ libraryId: previousLibraryId! })
          : undefined;
        if (previousClosePromise) {
          void previousClosePromise
            .then((closeResult) => {
              if (!closeResult.ok) {
                setWarning(t("toast.previousLibraryCloseFailed"));
              }
            })
            .catch(() => {
              setWarning(t("toast.previousLibraryCloseFailed"));
            })
            .finally(() => {
              if (previousCloseGeneration !== undefined) {
                clearLibraryClosePending(
                  previousLibraryId!,
                  previousCloseGeneration,
                );
              }
            });
        }
        await firstPagePromise;
        await refreshRecentLibraries(summary.displayPath);
        activated = true;
        setNotice(t("toast.libraryImportComplete", { name: summary.displayName }));
      } finally {
        setLibraryLoading(null);
        setUiState(activated ? "ready" : "idle");
      }
    });
    return activated;
  }

  async function completeImportCopy() {
    if (!api || !importValidated) return;
    // Serpent-1tio: the validated dialog must disappear the moment the import
    // starts; the blocking import overlay is the only indicator from here until completion.
    const validated = importValidated;
    const startedAt = Date.now();
    setImportValidated(null);
    try {
      const result = await runCurrentImportRpc(() =>
        api.importLibraryCopy({
          importId: validated.importId,
        }),
      );
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          setNotice(t("toast.importCancelled"));
        } else {
          throw new LibraryOperationError(result.error);
        }
        return;
      }
      setImportProgress(null);
      if (await activateImportedLibrary(result.value)) {
        playTaskCompletionSound(startedAt);
      }
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      showBlockingError(
        t("dialog.blockingError.libraryImportFailed"),
        toMessage(caught, t("toast.importFailed"), locale),
      );
      setImportProgress(null);
    }
  }

  async function completeImportInPlace() {
    if (!api || !importValidated) return;
    // Serpent-1tio: same immediate-dismissal contract as completeImportCopy —
    // the validated dialog closes as soon as the import starts and the
    // persistent activity strip (正在导入资源库) becomes the only indicator.
    const validated = importValidated;
    const startedAt = Date.now();
    setImportValidated(null);
    try {
      const result = await runCurrentImportRpc(async () => {
        setImportProgress({
          type: "import.progress",
          importId: validated.importId,
          phase: "open",
          filesProcessed: 0,
          totalFiles: 0,
          bytesProcessed: 0,
          totalBytes: 0,
        });
        return api.importLibraryOpenInPlace({
          importId: validated.importId,
        });
      });
      if (!result.ok) {
        if (result.error.code === "CANCELLED") {
          setNotice(t("toast.importCancelled"));
        } else {
          throw new LibraryOperationError(result.error);
        }
        return;
      }
      setImportProgress(null);
      if (await activateImportedLibrary(result.value)) {
        playTaskCompletionSound(startedAt);
      }
    } catch (caught) {
      playTaskCompletionSound(startedAt);
      showBlockingError(
        t("dialog.blockingError.libraryImportFailed"),
        toMessage(caught, t("toast.importFailed"), locale),
      );
      setImportProgress(null);
    }
  }

  const showLinkedTransferWarning = useEffectEvent((problem: "cleanup" | "recovery") => {
    const view = libraryViewSessionRef.current;
    setWarning(t(problem === "cleanup" ? "toast.linkedCleanupPending" : "toast.linkedRecoveryPending"), {
      action: {
        kind: "retry",
        label: t("common.retry"),
        onAction: () => {
          if (libraryViewSessionRef.current === view) void refreshAssets();
        },
      },
    });
  });
  useEffect(() => {
    if (library?.linkedTransferWarning) showLinkedTransferWarning(library.linkedTransferWarning);
  }, [library?.libraryId, library?.linkedTransferWarning]);

  const applyCommittedMoveCounts = useEffectEvent((
    libraryId: string,
    changes: Parameters<typeof projectMoveCounts>[1],
  ) => {
    const view = libraryViewSessionRef.current;
    if (view.libraryId !== libraryId) return;
    const token = { libraryId, generation: view.generation };
    if (!folderMutationProjectionGateRef.current.noteMutation(token)) return;
    const patch = projectMoveCounts(folders, changes, showIgnoredItems);
    setFolders(patch.sidebar);
    setLinkedFolders(patch.linked);
    setFolderBrowseEntries(patch.cards);
    setRootAssetCount(patch.root);
    setAllAssetCount(patch.all);
    if (hasActiveBrowseFiltersForProjection) {
      setFilteredFolderCountRefreshToken((value) => value + 1);
    }
  });

  useEffect(() => {
    if (!api || !library) return;
    const effectLibraryId = library.libraryId;
    const isEffectLibraryCurrent = () =>
      libraryRef.current?.libraryId === effectLibraryId;
    let reloadTimer: number | undefined;
    let reloadInFlight = false;
    let reloadQueued = false;
    let networkReloadCooldownTimer: number | undefined;
    let lastNetworkReloadAt = 0;
    let assetChangeDebounceTimer: number | undefined;
    const scheduleSilentReload = () => {
      if (reloadTimer !== undefined) window.clearTimeout(reloadTimer);
      reloadTimer = window.setTimeout(() => {
        reloadTimer = undefined;
        if (!isEffectLibraryCurrent()) return;
        if (reloadInFlight) {
          reloadQueued = true;
          return;
        }
        reloadInFlight = true;
        void reloadCurrentContentRef
          .current()
          .catch(() => undefined)
          .finally(() => {
            reloadInFlight = false;
            if (!isEffectLibraryCurrent()) return;
            if (reloadQueued) {
              reloadQueued = false;
              scheduleSilentReload();
            }
          });
      }, 120);
    };
    const scheduleNetworkLibraryReload = () => {
      const now = Date.now();
      const elapsed = now - lastNetworkReloadAt;
      if (lastNetworkReloadAt === 0 || elapsed >= NETWORK_LIBRARY_RELOAD_INTERVAL_MS) {
        lastNetworkReloadAt = now;
        scheduleSilentReload();
        return;
      }
      // A burst of thumbnail/job writes can bump the shared sequence many
      // times. Keep one trailing refresh so the latest committed asset set is
      // observed without turning every sequence bump into a full search.
      if (networkReloadCooldownTimer !== undefined) return;
      networkReloadCooldownTimer = window.setTimeout(() => {
        networkReloadCooldownTimer = undefined;
        lastNetworkReloadAt = Date.now();
        scheduleSilentReload();
      }, NETWORK_LIBRARY_RELOAD_INTERVAL_MS - elapsed);
    };
    const unsubscribe = api.onAssetsChanged((event) => {
      if (event.libraryId !== effectLibraryId || !isEffectLibraryCurrent()) return;
      if (event.linkedTransferWarning) showLinkedTransferWarning(event.linkedTransferWarning);
      if (event.folderCountDeltas?.length) {
        applyCommittedMoveCounts(event.libraryId, event.folderCountDeltas);
      }
      setLayoutThumbnailArtifacts({
        libraryId: library.libraryId,
        ids: new Map(),
      });
      void refreshOperationHistory();
      // Serpent-yqrl: while a user import is applying, each committed asset
      // triggers a silent canvas refresh so cards appear one-by-one.
      if (uiStateRef.current === "importing" || importProgressRef.current) {
        scheduleSilentReload();
        return;
      }
      // Serpent-关联刷新: batch mutations (delete/trash/relink) broadcast one
      // asset.changed per asset — debounce so a 500-asset delete triggers one
      // reconcile instead of 500 queued full reloads. Local removal already
      // cleared the cards; this reload only reconciles derived data.
      if (assetChangeDebounceTimer !== undefined) {
        window.clearTimeout(assetChangeDebounceTimer);
      }
      const latestEvent = event;
      assetChangeDebounceTimer = window.setTimeout(() => {
        assetChangeDebounceTimer = undefined;
        void Promise.resolve().then(async () => {
          try {
            if (!isEffectLibraryCurrent()) return;
            const preservedScrollTop = workspaceCanvasRef.current?.scrollTop ?? 0;
            const viewedBeforeReload = previewAssetRef.current;
            await reloadCurrentContentRef.current();
            if (!isEffectLibraryCurrent()) return;
            if (workspaceCanvasRef.current && preservedScrollTop > 0 && !previewAssetRef.current) {
              workspaceCanvasRef.current.scrollTop = preservedScrollTop;
            }
            const currentSelectedIds = selectedAssetIdsRef.current;
            if (currentSelectedIds.length > 0 && !showTrashLiveRef.current) {
              const aliveRes = await api.listAssets({
                libraryId: effectLibraryId,
                assetIds: currentSelectedIds,
                recursive: true,
                showIgnored: true,
              });
              if (isEffectLibraryCurrent() && aliveRes.ok) {
                const aliveIds = new Set(
                  aliveRes.value
                    .filter((item) => item.deletedAt === null)
                    .map((item) => item.assetId),
                );
                if (aliveIds.size < currentSelectedIds.length) {
                  const kept = currentSelectedIds.filter((id) => aliveIds.has(id));
                  selectedAssetIdsRef.current = kept;
                  setSelectedAssetIds(kept);
                  if (selectedAssetIdRef.current && !aliveIds.has(selectedAssetIdRef.current)) {
                    setSelectedAssetId(kept.at(-1));
                  }
                }
              }
            }
            const viewedNow = previewAssetRef.current;
            if (viewedNow && viewedBeforeReload?.assetId === viewedNow.assetId) {
              const checkRes = await api.listAssets({
                libraryId: effectLibraryId,
                assetIds: [viewedNow.assetId],
                recursive: true,
                showIgnored: true,
              });
              if (isEffectLibraryCurrent() && previewAssetRef.current?.assetId === viewedNow.assetId && checkRes.ok) {
                const latestViewed = checkRes.value[0];
                const switchNext = () =>
                  advanceOpenViewerRef.current(viewedNow.assetId);
                if (!latestViewed || latestViewed.deletedAt !== null) {
                  let inTrash = latestViewed?.deletedAt !== null;
                  if (!inTrash) {
                    const trashRes = await api.listTrash({ libraryId: effectLibraryId });
                    inTrash =
                      trashRes.ok &&
                      trashRes.value.some((item) => item.assetId === viewedNow.assetId);
                  }
                  if (inTrash && !showTrashLiveRef.current) {
                    setViewerExternalBannerEntry({
                      assetId: viewedNow.assetId,
                      banner: {
                        kind: "trashed",
                        onRestore: () => {
                          void api
                            .restoreAssets({
                              libraryId: effectLibraryId,
                              assetIds: [viewedNow.assetId],
                              conflictStrategy: "keep-both",
                            })
                            .then((res) => {
                              if (res.ok) {
                                setViewerExternalBannerEntry(null);
                                void reloadCurrentContentRef.current();
                              }
                            });
                        },
                        onSwitchNext: switchNext,
                      },
                    });
                  }
                } else {
                  setPreviewAsset((curr) =>
                    curr?.assetId === latestViewed.assetId ? latestViewed : curr,
                  );
                  const originalFolderKey =
                    viewedBeforeReload.locationKind === "managed"
                      ? (viewedBeforeReload.managedFolderId ?? "root")
                      : (viewedBeforeReload.linkedFolderId ?? "linked");
                  const latestFolderKey =
                    latestViewed.locationKind === "managed"
                      ? (latestViewed.managedFolderId ?? "root")
                      : (latestViewed.linkedFolderId ?? "linked");
                  if (originalFolderKey !== latestFolderKey) {
                    const folderName = resolveFolderDisplayName(
                      latestViewed.locationKind === "managed"
                        ? (latestViewed.managedFolderId ?? null)
                        : (latestViewed.linkedFolderId ?? null),
                      foldersLiveRef.current,
                      linkedFoldersLiveRef.current,
                      t("scope.rootFolder"),
                    ).name;
                    setViewerExternalBannerEntry({
                      assetId: viewedNow.assetId,
                      banner: {
                        kind: "moved",
                        targetFolderName: folderName,
                        onSwitchNext: switchNext,
                      },
                    });
                  } else {
                    setViewerExternalBannerEntry(null);
                  }
                }
              }
            }
            const currentSelectedAssetId = selectedAssetIdRef.current;
            if (currentSelectedAssetId) {
              const metadata = await api.getAssetMetadata({
                libraryId: effectLibraryId,
                assetId: currentSelectedAssetId,
              });
              if (isEffectLibraryCurrent() && metadata.ok &&
                selectedAssetIdRef.current === currentSelectedAssetId) {
                applyLoadedMetadata(currentSelectedAssetId, metadata.value);
              }
            }
            if (!isEffectLibraryCurrent()) return;
            if (latestEvent.source === "text-save") {
              setNotice(t("toast.textFileSaved"));
            } else if (latestEvent.source === "watcher") {
              const missing = latestEvent.missingCount
                ? t("toast.diskSyncedMissing", { count: latestEvent.missingCount })
                : "";
              setNotice(
                t("toast.diskSyncedAuto", {
                  count: latestEvent.changedCount,
                  missing,
                }),
              );
            }
            // source === 'client' / 'content-replace' / 'sync' (or omitted): silent
            // canvas + folder-tree refresh. `sync` is WebDAV replay; do not toast.
          } catch (caught) {
            if (isEffectLibraryCurrent()) {
              setError(toMessage(caught, t("toast.diskChangedRefreshFailed"), locale));
            }
          }
        });
      }, 300);
    });
    let historyTimer: number | undefined;
    const scheduleHistoryRefresh = () => {
      if (historyTimer !== undefined) window.clearTimeout(historyTimer);
      historyTimer = window.setTimeout(() => {
        historyTimer = undefined;
        void refreshOperationHistory();
      }, 1500);
    };
    const onWindowFocusRefreshHistory = () => {
      if (isEffectLibraryCurrent()) void refreshOperationHistory();
    };
    window.addEventListener("focus", onWindowFocusRefreshHistory);
    const unsubscribeLibraryChanged = api.onLibraryChanged((event) => {
      if (event.libraryId !== effectLibraryId || !isEffectLibraryCurrent()) return;
      void refreshOperationHistory();
      scheduleHistoryRefresh();
      // Cross-process change-sequence bumps are not asset mutation counts.
      // Refresh silently without forging an asset.changed payload.
      const importing =
        uiStateRef.current === "importing" || Boolean(importProgressRef.current);
      if (shouldRefreshContentForLibraryChange({
        networkStorage: library.networkStorage,
        importing,
      })) {
        if (!importing && library.networkStorage === true) {
          scheduleNetworkLibraryReload();
        } else {
          scheduleSilentReload();
        }
        return;
      }
      // revision_artifacts / jobs writes also bump change-sequence. The grid
      // is patched by onThumbnailEvent; a full searchAssets here freezes the
      // canvas after large imports (Serpent-yti0). Asset-set mutations still
      // arrive on asset.changed. NAS/SMB libraries are the exception: their
      // database change sequence is the cross-instance signal because the
      // other computer's asset.changed event cannot reach this renderer.
    });
    return () => {
      if (reloadTimer !== undefined) window.clearTimeout(reloadTimer);
      if (networkReloadCooldownTimer !== undefined) {
        window.clearTimeout(networkReloadCooldownTimer);
      }
      if (historyTimer !== undefined) window.clearTimeout(historyTimer);
      if (assetChangeDebounceTimer !== undefined) {
        window.clearTimeout(assetChangeDebounceTimer);
      }
      window.removeEventListener("focus", onWindowFocusRefreshHistory);
      unsubscribe();
      unsubscribeLibraryChanged();
    };
  }, [api, applyLoadedMetadata, library, locale, refreshOperationHistory, setError, setNotice, t]);

  useEffect(() => {
    if (!api) return;
    return api.onProgress((event) => {
      if (event.type === "export.progress") {
        setExportProgress(event);
        if (event.phase === "complete") {
          const startedAt = exportStartedAtRef.current;
          exportStartedAtRef.current = null;
          if (startedAt !== null) playTaskCompletionSound(startedAt);
          setNotice(
            t("toast.exportComplete", {
              files: event.totalFiles,
              bytes: formatBytes(event.totalBytes),
            }),
          );
        } else if (event.phase === "cancelled") {
          exportStartedAtRef.current = null;
          setNotice(t("toast.exportCancelled"));
        } else if (event.phase === "failed") {
          const startedAt = exportStartedAtRef.current;
          exportStartedAtRef.current = null;
          if (startedAt !== null) playTaskCompletionSound(startedAt);
        }
      } else if (event.type === "import.progress") {
        if (
          !shouldApplyImportProgressEvent(
            event,
            importAwaitingUserDecisionRef.current,
            null,
            {
              rpcInFlight: importRpcDepthRef.current > 0,
              current: importProgressRef.current,
              retiredImportIds: retiredImportIdsRef.current,
              activeImportId: activeImportIdRef.current
                ?? importProgressRef.current?.importId
                ?? null,
            },
          )
        ) {
          return;
        }
        setImportProgress(event);
        if (event.importId && !activeImportIdRef.current) {
          activeImportIdRef.current = event.importId;
        }
        if (["complete", "cancelled", "failed"].includes(event.phase)) {
          addRetiredImportId(retiredImportIdsRef.current, event.importId);
          importInterruptRef.current = null;
          setImportInterrupt(null);
          setImportProgress(null);
          setLibraryTransferKind("import");
        }
      } else if (event.type === "sync.progress") {
        if (event.phase === "complete") {
          setSyncProgress(null);
          setSyncLastError(null);
          const startedAt = syncRunStartedAtRef.current;
          syncRunStartedAtRef.current = null;
          // 完成事件 filesDone=0（worker 不携带 report）。有实际传输时
          // 播完成音并重拉 Inspector；卡片状态标识代替 toast。
          const didNotify = syncRunNotifiedRef.current;
          if (didNotify) {
            syncRunNotifiedRef.current = false;
            if (startedAt !== null) playTaskCompletionSound(startedAt);
          }
          // 元数据回放可能不发 asset.changed，或选中项未变。F5 原先也不
          // 重拉 Inspector；同步结束后补拉当前选中项标签/描述。
          const selected = selectedAssetIdRef.current;
          if (selected && didNotify) {
            void refreshAfterAiRef.current(selected);
          }
        } else {
          setSyncProgress(event);
          if (event.filesTotal > 0 && !syncRunNotifiedRef.current) {
            syncRunNotifiedRef.current = true;
          }
        }
      } else if (event.type === "asset.fileOperation.progress") {
        if (event.libraryId !== libraryRef.current?.libraryId) return;
        setFileBatch(previous => {
          if (event.phase === "prepare") return event;
          if (previous?.operationId !== event.operationId) return previous;
          return event.phase === "complete" || event.phase === "failed" ? null : event;
        });
      } else if (event.type === "delete.progress") {
        if (event.phase === "complete" || event.phase === "failed" || event.phase === "cancelled") {
          setDeleteProgress(null);
        } else {
          setDeleteProgress(event);
        }
      }
    });
  }, [api, setNotice, t]);

  const importAwaitingUserDecision = Boolean(
    (conflicts && conflictPhase) ||
      imageSequenceImportOffer ||
      importSourceFailurePlan,
  );
  importAwaitingUserDecisionRef.current = importAwaitingUserDecision;
  const importOverlayReady = isBlockingImportOverlayVisible(
    uiState,
    importProgress,
    importAwaitingUserDecision,
    {
      rpcInFlight: importRpcInFlight,
      overlayDismissed: importOverlayDismissed,
    },
  );
  const blockingImportOverlayVisible = useDelayedVisibility(
    importOverlayReady,
    LIBRARY_LOADING_DISPLAY_DELAY_MS,
  );
  const blockingDeleteOverlayVisible =
    isActiveDeleteProgress(deleteProgress) && deleteProgress.totalFiles >= 2;
  const fileBatchVisible = useDelayedVisibility(
    Boolean(fileBatch && fileBatch.libraryId === library?.libraryId), 400,
  );
  const blockingDeleteCancelable = isDeleteProgressCancelable(deleteProgress);
  const blockingImportCancelable =
    Boolean(importProgress?.importId) && importProgress?.cancelable !== false;

  const dialogEscapeSnapshot = useMemo((): DialogEscapeSnapshot => {
    return {
      assetRenameOpen: Boolean(assetRenameDialog),
      imageSequenceImportOpen: Boolean(imageSequenceImportOffer),
      imageSequenceDialogOpen: Boolean(imageSequenceDialog),
      batchRelinkOpen: Boolean(batchRelinkPreview),
      restoreOpen: Boolean(restoreDialog),
      moveOpen: Boolean(moveDialog),
      collectionEditorOpen: Boolean(collectionEditor),
      exportDialogOpen,
      importLibraryChooserOpen,
      openLibraryChooserOpen,
      appSettingsOpen,
      librarySettingsOpen,
      appLogOpen,
      scriptSandboxPreviewOpen,
      aboutOpen,
      releaseNotesOpen,
      openSourceLicensesOpen,
      mediaJobsOpen: Boolean(mediaJobsOpen && library !== null),
      linkedRulesEditorOpen: Boolean(linkedRulesEditor),
      convertLinkedOpen: Boolean(convertLinkedDialog.folderId),
      dialogOpen: Boolean(dialog),
      pluginTrustPromptOpen: false,
      fatalAlertOpen: Boolean(fatalAlertMessage),
      aiConnectionFailureOpen: aiConnectionFailureGate.open,
      conflictsImportId: conflictPhase ? (conflicts?.importId ?? null) : null,
      sourceFailureImportId: importSourceFailurePlan?.importId ?? null,
      importDecisionSubmitting,
      blockingImportOpen: blockingImportOverlayVisible,
      blockingImportCancelable,
      blockingDeleteOpen: blockingDeleteOverlayVisible || fileBatchVisible,
      blockingDeleteCancelable,
    };
  }, [
    assetRenameDialog,
    imageSequenceImportOffer,
    imageSequenceDialog,
    batchRelinkPreview,
    restoreDialog,
    moveDialog,
    collectionEditor,
    exportDialogOpen,
    importLibraryChooserOpen,
    openLibraryChooserOpen,
    appSettingsOpen,
    librarySettingsOpen,
    appLogOpen,
    scriptSandboxPreviewOpen,
    aboutOpen,
    releaseNotesOpen,
    openSourceLicensesOpen,
    mediaJobsOpen,
    library,
    linkedRulesEditor,
    convertLinkedDialog.folderId,
    dialog,
    fatalAlertMessage,
    aiConnectionFailureGate.open,
    conflicts?.importId,
    conflictPhase,
    importSourceFailurePlan?.importId,
    importDecisionSubmitting,
    blockingImportOverlayVisible,
    blockingImportCancelable,
    blockingDeleteOverlayVisible,
    fileBatchVisible,
    blockingDeleteCancelable,
  ]);

  useDialogEscapeDismiss({
    api: api ?? null,
    snapshot: dialogEscapeSnapshot,
    cancelAssetRename,
    cancelImageSequenceImport: () => {
      postImportSequencePlanRef.current = null;
      setImageSequenceImportOffer(null);
      setImageSequenceImportError(null);
      if (imageSequenceConfirmPurpose === "import") {
        setImportProgress(null);
      }
    },
    cancelImageSequenceDialog: () => setImageSequenceDialog(null),
    cancelBatchRelink,
    setRestoreDialog,
    setMoveDialog,
    setCollectionEditor,
    setExportDialogOpen,
    setImportLibraryChooserOpen,
    setOpenLibraryChooserOpen,
    setAppSettingsOpen: (nextOpen) => {
      if (nextOpen && !isPrimaryWindowRef.current) return;
      if (!nextOpen && appSettingsRequestCloseRef.current) {
        appSettingsRequestCloseRef.current();
        return;
      }
      setAppSettingsOpen(nextOpen);
    },
    setLibrarySettingsOpen: (nextOpen) => {
      if (nextOpen && !isPrimaryWindowRef.current) return;
      if (!nextOpen && librarySettingsRequestCloseRef.current) {
        librarySettingsRequestCloseRef.current();
        return;
      }
      setLibrarySettingsOpen(nextOpen);
    },
    setAppLogOpen,
    setScriptSandboxPreviewOpen,
    setAboutOpen,
    setReleaseNotesOpen,
    setOpenSourceLicensesOpen,
    setMediaJobsOpen,
    setLinkedRulesEditor,
    resetConvertLinkedDialog: () => {
      setConvertLinkedDialog({ folderId: "", name: "", targetFolderId: "" });
    },
    setDialog: (value) => {
      // Serpent-kipk: required no-library surface cannot dismiss; Escape returns
      // to the start phase instead of leaving an empty canvas.
      if (value === null && !library) {
        setCreateLibraryPhase("start");
        return;
      }
      setDialog(value);
    },
    setShowCollectionInput,
    setConflicts: (value) => {
      if (value === null) {
        clearImportConflictsUi();
        setImportProgress(null);
      } else presentImportConflicts(value);
    },
    setSourceFailurePlan: (value) => {
      if (value === null) {
        clearImportSourceFailureUi();
        setImportProgress(null);
      }
    },
    setError,
    onDismissFatalAlert: dismissFatalAlert,
    onAbortAiConnectionFailure: onAiConnectionFailureAbort,
    onCancelBlockingImport: () => {
      void cancelImport("abandon");
    },
    onDismissBlockingImport: dismissImportOverlay,
    onCancelBlockingDelete: () => {
      void cancelDiskDelete();
    },
  });

  const criticalConfirmation = useCriticalConfirmationPrompt(shellApi);
  const libraryLoadingVisible = useDelayedVisibility(
    libraryLoading !== null && criticalConfirmation.request === null,
    LIBRARY_LOADING_DISPLAY_DELAY_MS,
  );
  const mcpScriptApproval = useMcpScriptApproval(shellApi);

  const dialogFocusTrapActive = Boolean(
    dialog ||
      conflicts ||
      importSourceFailurePlan ||
      importSpacePlan ||
      assetRenameDialog ||
      batchRelinkPreview ||
      restoreDialog ||
      moveDialog ||
      collectionEditor ||
      exportDialogOpen ||
      importLibraryChooserOpen ||
      openLibraryChooserOpen ||
      appSettingsOpen ||
      librarySettingsOpen ||
      appLogOpen ||
      scriptSandboxPreviewOpen ||
      Boolean(findDuplicatesTarget) ||
      aboutOpen ||
      releaseNotesOpen ||
      openSourceLicensesOpen ||
      Boolean(smartCollectionSettings) ||
      Boolean(imageSequenceDialog) ||
      Boolean(imageSequenceImportOffer) ||
      Boolean(fatalAlertMessage) ||
      aiConnectionFailureGate.open ||
      (mediaJobsOpen && library !== null) ||
      linkedRulesEditor ||
      convertLinkedDialog.folderId ||
      libraryLoadingVisible ||
      pluginUiDialogOpen ||
      blockingImportOverlayVisible ||
      blockingDeleteOverlayVisible ||
      fileBatchVisible ||
      Boolean(
        exportProgress &&
          !["complete", "cancelled", "failed"].includes(exportProgress.phase),
      ) ||
      criticalConfirmation.request !== null ||
      mcpScriptApproval.request !== null ||
      localConfirmation !== null ||
      unsavedPluginPrompt !== null,
  );
  useDialogFocusTrap(
    dialogFocusTrapActive,
    (unsavedPluginPrompt ? "unsaved-plugin-confirm" : undefined)
      ?? localConfirmation?.id
      ?? mcpScriptApproval.request?.requestId
      ?? criticalConfirmation.request?.requestId
      ?? (findDuplicatesTarget ? "find-duplicates-dialog" : undefined)
      ?? resolveDialogEscapeAction(dialogEscapeSnapshot).kind,
  );

  useWindowsBrowseShortcutBridge({
    shell: shellApi,
    enabled: Boolean(library) && !showTagManagement && !showPluginSidebarView,
    browseAcceleratorsBlocked:
      dialogFocusTrapActive ||
      Boolean(previewAsset),
    // The bridge checks document.activeElement itself for text focus; passing
    // the React state here could leave accelerators disabled after a focused
    // field is removed along with its modal.
    applicationAcceleratorsBlocked: dialogFocusTrapActive,
  });

  useEffect(() => {
    // Serpent-0rk: freeze shell pointer targets while any modal is open.
    document.body.classList.toggle("serpent-modal-open", dialogFocusTrapActive);
    return () => {
      document.body.classList.remove("serpent-modal-open");
    };
  }, [dialogFocusTrapActive]);

  function advanceOpenViewer(removedId: string) {
    const viewed = previewAssetRef.current;
    if (!viewed || viewed.assetId !== removedId) return;
    const index = visibleAssets.findIndex((item) => item.assetId === removedId);
    const next = index >= 0
      ? visibleAssets[index + 1] ?? (index > 0 ? visibleAssets[index - 1] ?? null : null)
      : null;
    if (next) navigateAssetPreview(next);
    else void closeAssetPreview();
  }
  advanceOpenViewerRef.current = advanceOpenViewer;

  useWorkspaceTabShortcuts({
    enabled: Boolean(library),
    platform: SHORTCUT_PLATFORM,
    busy,
    tabCount: workspaceTabsState.tabs.length,
    previewOpen: Boolean(previewAsset),
    canReopenClosedTab,
    onNewTab: () => {
      void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
        if (ok) void addWorkspaceTab();
      });
    },
    onCloseTab: () => {
      const dirtyFilter = getDirtyFilterForClosingTab(workspaceTabsState.activeTabId);
      void (dirtyFilter
        ? confirmLeaveDirtyPluginView(dirtyFilter)
        : Promise.resolve(true)
      ).then((ok) => {
        if (ok) void closeWorkspaceTab(workspaceTabsState.activeTabId);
      });
    },
    onReopenClosedTab: () => {
      void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
        if (ok) void reopenClosedWorkspaceTab();
      });
    },
    onNextTab: () => {
      const tabs = workspaceTabsState.tabs;
      if (tabs.length <= 1) return;
      const idx = tabs.findIndex((tab) => tab.id === workspaceTabsState.activeTabId);
      const nextTab = tabs[(idx + 1 + tabs.length) % tabs.length];
      if (!nextTab || nextTab.id === workspaceTabsState.activeTabId) return;
      void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
        if (ok) void selectWorkspaceTab(nextTab.id);
      });
    },
    onPrevTab: () => {
      const tabs = workspaceTabsState.tabs;
      if (tabs.length <= 1) return;
      const idx = tabs.findIndex((tab) => tab.id === workspaceTabsState.activeTabId);
      const prevTab = tabs[(idx - 1 + tabs.length) % tabs.length];
      if (!prevTab || prevTab.id === workspaceTabsState.activeTabId) return;
      void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
        if (ok) void selectWorkspaceTab(prevTab.id);
      });
    },
    onSelectTabIndex: (targetIndex) => {
      const targetTab = workspaceTabsState.tabs[targetIndex];
      if (!targetTab || targetTab.id === workspaceTabsState.activeTabId) return;
      void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
        if (ok) void selectWorkspaceTab(targetTab.id);
      });
    },
  });

  useBrowseCommandKeyboard({
    enabled: Boolean(library) && !showTagManagement && !showPluginSidebarView && !previewUsesFormatViewer,
    platform: SHORTCUT_PLATFORM,
    previewOpen: Boolean(previewAsset),
    showTrash,
    activeCollectionId,
    libraryOpen: Boolean(library),
    busy,
    selectedAsset: previewAsset ?? selectedAsset,
    selectedAssets: previewAsset ? [previewAsset] : selectedAssets,
    selectedAssetIds: previewAsset ? [previewAsset.assetId] : selectedAssetIds,
    pasteDestinationFolderId: browsePasteDestination,
    diskDeleteAssetIds: diskDeleteKeyboardTargets.assetIds,
    diskDeleteFolderIds: diskDeleteKeyboardTargets.folderIds,
    searchInputRef,
    onOpenExternal: (assetId) => {
      void handleOpenExternal(assetId);
    },
    onTrashManaged: (assetIds) => {
      const viewedId = previewAssetRef.current?.assetId;
      void trashManagedAssets(assetIds).then(() => {
        if (viewedId && assetIds.includes(viewedId)) advanceOpenViewer(viewedId);
      });
    },
    onRename: openAssetRename,
    onCutFiles: (assetIds, folderIds) => { void handleCopyAssetFiles(assetIds, "cut", folderIds); },
    selectedFolderIds: selectedFolderIds.filter(id => folders.some(folder => folder.folderId === id)),
    onCopyFiles: (assetIds) => {
      void handleCopyAssetFiles(assetIds);
    },
    onCopyFilePath: (assetId) => {
      void handleCopyFilePath(assetId);
    },
    onPasteIntoFolder: dispatchClipboardPaste,
    onRevealInFolder: (assetId) => {
      void handleRevealInFolder(assetId);
    },
    onShowInLibraryFolder: (assetId) => {
      void showAssetInContainingFolder(assetId);
    },
    onDiskDelete: (assetIds, folderIds) => {
      requestSelectionDiskDelete([...assetIds], folderIds);
    },
    onPermanentDelete: (assetIds) => {
      const viewedId = previewAssetRef.current?.assetId;
      void deletePermanentFromTrash([...assetIds]).then((removed) => {
        if (removed && viewedId && assetIds.includes(viewedId)) advanceOpenViewer(viewedId);
      });
    },
    onRemoveFromCurrentCollection: (assetIds) => {
      if (!activeCollectionId) return;
      const viewedId = previewAssetRef.current?.assetId;
      void batchRemoveSelectionFromCollection(activeCollectionId, [...assetIds]).then((removed) => {
        if (removed && viewedId && assetIds.includes(viewedId)) advanceOpenViewer(viewedId);
      });
    },
    onRefreshDisk: () => {
      void refreshAssets();
    },
  });

  usePluginShortcutKeyboard({
    enabled: Boolean(library) && !showTagManagement && !showPluginSidebarView,
    platform: SHORTCUT_PLATFORM,
    pluginApi: (window as RendererWindow).serpent?.plugins,
    libraryId: library?.libraryId,
    refreshKey: pluginSidebarRefreshKey,
    previewOpen: Boolean(previewAsset),
    selectedAssetIds,
    selectedAssets,
    context: pluginSurfaceContext,
  });

  usePluginInputCaptureFanIn({
    shell: shellApi,
    enabled: Boolean(library),
    previewOpen: Boolean(previewAsset),
  });
  usePluginInputCaptureModalSeam({
    shell: shellApi,
    snapshot: dialogEscapeSnapshot,
  });

  useWorkspaceMouseNavigation({
    enabled: Boolean(library),
    onBack: () => {
      void goWorkspaceBack();
    },
    onForward: () => {
      void goWorkspaceForward();
    },
  });

  // Serpent-166q: macOS Edit → Copy accelerator (custom menu, not role:copy).
  useEffect(() => {
    if (!shellApi) return;
    return shellApi.onCopySelection(() => {
      if (dispatchFocusedTagClipboardCommand("copy")) return;
      const target = document.activeElement;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable) ||
        hasNonEmptyDomTextSelection()
      ) {
        void shellApi.nativeEditCopy();
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        void shellApi.nativeEditCopy();
        return;
      }
      if (showTrash || !library) {
        void shellApi.nativeEditCopy();
        return;
      }
      if (copyClipboardSelection("copy")) {
        return;
      }
      void shellApi.nativeEditCopy();
    });
  }, [
    shellApi,
    previewAsset,
    showTrash,
    library,
    selectedAssets,
    selectedAssetIds,
    handleCopyAssetFiles,
    copyClipboardSelection,
  ]);

  useEffect(() => {
    managedImportTargetFolderIdRef.current = undefined;
  }, [library?.libraryId]);

  // 打开库后拉取同步绑定状态（库切换器 link/link-off 图标）。
  const activeLibraryId = library?.libraryId;
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setSyncLastError(null);
      if (!api || !activeLibraryId) {
        if (!cancelled) setSyncBindingStatus("none");
        return;
      }
      const result = await api.syncGetBinding({ libraryId: activeLibraryId });
      if (cancelled) return;
      if (result.ok && result.value) {
        setSyncBindingStatus(result.value.enabled ? "enabled" : "disabled");
      } else {
        setSyncBindingStatus("none");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, activeLibraryId]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        !library ||
        busy ||
        showTrash ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (
        document.activeElement instanceof HTMLIFrameElement ||
        activePluginSidebarViewIdRef.current !== null ||
        previewUsesFormatViewerRef.current
      ) {
        return;
      }
      if (hasActiveModalDialog()) return;

      const pastedText = event.clipboardData?.getData("text/plain") ?? "";
      const pastedHtml = event.clipboardData?.getData("text/html") ?? "";
      const hasClipboardFiles = (event.clipboardData?.files?.length ?? 0) > 0;

      // When Chromium already reports OS clipboard files and browse paste has
      // a resolved destination, skip the redundant bitmap-IPC roundtrip and
      // route directly to file import so single-file pastes finish without extra delay.
      event.preventDefault();
      if (hasClipboardFiles && browsePasteDestination !== undefined) {
        pasteOsClipboardFiles(browsePasteDestination);
        return;
      }
      void pasteClipboardImage({
        targetFolderId:
          browsePasteDestination === undefined
            ? managedImportTargetFolderIdRef.current
            : (browsePasteDestination ?? undefined),
        onNoClipboardImage: async () => {
          const folderId =
            browsePasteDestination === undefined
              ? (managedImportTargetFolderIdRef.current ?? null)
              : (browsePasteDestination ?? null);
          if (!hasClipboardFiles && await tryOpenClipboardOnlineLink(folderId, pastedText, pastedHtml)) {
            return;
          }
          if (browsePasteDestination === undefined) return;
          pasteOsClipboardFiles(browsePasteDestination);
        },
      });
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [
    activePluginSidebarViewId,
    library,
    busy,
    showTrash,
    browsePasteDestination,
    managedImportTargetFolderIdRef,
    pasteClipboardImage,
    pasteOsClipboardFiles,
    tryOpenClipboardOnlineLink,
  ]);

  // Toggle both side panels simultaneously (Ctrl+B on Windows/Linux, Cmd+B on macOS).
  useEffect(() => {
    const onToggleSidePanelsKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const modMatched = IS_MAC_PLATFORM
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;
      if (!modMatched || event.altKey || event.shiftKey || event.key.toLowerCase() !== "b") {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (hasActiveModalDialog()) return;
      event.preventDefault();
      if (leftOpen || rightOpen) {
        setLeftOpen(false);
        setRightOpen(false);
      } else {
        setLeftOpen(true);
        setRightOpen(true);
      }
    };
    const onPluginToggleSidePanels = () => {
      if (hasActiveModalDialog()) return;
      if (leftOpen || rightOpen) {
        setLeftOpen(false);
        setRightOpen(false);
      } else {
        setLeftOpen(true);
        setRightOpen(true);
      }
    };
    const onPluginOpenSettings = (event: Event) => {
      if (!isPrimaryWindowRef.current) return;
      const detail = (event as CustomEvent<{ pluginId?: string }>).detail;
      const targetPluginId = detail?.pluginId?.trim();
      if (!targetPluginId) return;
      setAppSettingsCategory("general");
      setAppSettingsOpen(true);
      setRequestedPluginSettings((prev) => ({
        pluginId: targetPluginId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    };
    window.addEventListener("keydown", onToggleSidePanelsKey);
    window.addEventListener("serpent:plugin-toggle-side-panels", onPluginToggleSidePanels);
    window.addEventListener("serpent:plugin-open-settings", onPluginOpenSettings);
    return () => {
      window.removeEventListener("keydown", onToggleSidePanelsKey);
      window.removeEventListener("serpent:plugin-toggle-side-panels", onPluginToggleSidePanels);
      window.removeEventListener("serpent:plugin-open-settings", onPluginOpenSettings);
    };
  }, [leftOpen, rightOpen, setLeftOpen, setRightOpen]);

  useEffect(() => {
    if (
      dialog ||
      conflicts ||
      batchRelinkPreview ||
      restoreDialog ||
      collectionEditor
    )
      return;
    const requestViewerClose = () => {
      void confirmLeaveDirtyPluginViewRef.current({ activeFormatViewerOnly: true }).then((ok) => {
        if (ok) void (previewModalRef.current?.requestClose() ?? closeAssetPreview());
      });
    };
    const onShortcutInput = (shortcutInput: ShortcutEventLike, event: KeyboardEvent | MouseEvent) => {
      const target = event.target;
      const keyboard = shortcutInput.kind === "mouse" ? null : shortcutInput;
      if (
        previewAsset &&
        keyboard?.key === "Escape" &&
        !document.fullscreenElement &&
        !hasActiveModalDialog()
      ) {
        event.preventDefault();
        requestViewerClose();
        return;
      }
      if (
        document.activeElement instanceof HTMLIFrameElement ||
        activePluginSidebarViewIdRef.current !== null ||
        previewUsesFormatViewerRef.current
      ) {
        return;
      }
      if (hasActiveModalDialog()) return;
      if (previewAsset) {
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLElement &&
            (target.isContentEditable || target.closest('[role="dialog"]')))
        ) {
          return;
        }
        if (
          ((keyboard?.key === "Enter" && previewOpenedWithEnterRef.current) ||
            (keyboard?.key === " " && previewAsset.mediaType === "image" &&
              !previewAsset.sequence && !previewAsset.spriteSheet && !isGifDisplayName(previewAsset.displayName))) &&
          !keyboard.repeat && !keyboard.ctrlKey && !keyboard.metaKey && !keyboard.altKey && !keyboard.shiftKey &&
          !event.defaultPrevented && !isImeKeyboardEvent(keyboard) &&
          !(target instanceof HTMLElement && target.closest('button, a, [role="button"], [role="menuitem"]'))
        ) {
          event.preventDefault();
          requestViewerClose();
          return;
        }
        const previous = matchesRuntimeShortcut("viewer.previous", shortcutInput, SHORTCUT_PLATFORM);
        const next = matchesRuntimeShortcut("viewer.next", shortcutInput, SHORTCUT_PLATFORM);
        if ((previous || next) && !previewUsesFormatViewerRef.current) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (previous && previewIndex > 0) {
            navigateAssetPreview(visibleAssets[previewIndex - 1]!);
          } else if (next && previewIndex >= 0 && previewIndex < visibleAssets.length - 1) {
            navigateAssetPreview(visibleAssets[previewIndex + 1]!);
          }
        }
        return;
      }
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement &&
          (target.isContentEditable || target.closest('[role="dialog"]')))
      )
        return;
      if (
        target instanceof HTMLElement &&
        target.closest(
          'button:not(.asset-card), a, [role="button"]:not(.asset-card), [role="menuitem"]',
        )
      )
        return;
      if (!keyboard || (keyboard.key !== "Enter" && keyboard.key !== " ") || keyboard.repeat) return;
      if (
        !selectedAsset ||
        selectedAsset.availability !== "available" ||
        selectedAsset.deletedAt
      )
        return;
      event.preventDefault();
      openAssetPreview(selectedAsset, { openedWithEnter: keyboard.key === "Enter" });
    };
    const removeShortcutInputs = listenForShortcutInputs(document, onShortcutInput);
    return removeShortcutInputs;
  }, [
    batchRelinkPreview,
    closeAssetPreview,
    collectionEditor,
    conflicts,
    dialog,
    previewAsset,
    previewIndex,
    navigateAssetPreview,
    openAssetPreview,
    restoreDialog,
    selectedAsset,
    visibleAssets,
  ]);

  useEffect(() => {
    const shell = (window as RendererWindow).serpent?.shell;
    if (!shell?.onViewerEscapeRequest) return undefined;
    return shell.onViewerEscapeRequest(() => {
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      document.dispatchEvent(escape);
      if (escape.defaultPrevented) return;
      if (!previewAssetRef.current || hasActiveModalDialog()) return;
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
        return;
      }
      void confirmLeaveDirtyPluginViewRef.current({
        activeFormatViewerOnly: true,
      }).then((ok) => {
        if (ok) void (previewModalRef.current?.requestClose() ?? closeAssetPreview());
      });
    });
  }, [closeAssetPreview]);

  // macOS three-finger swipe while viewing → previous/next (same order as arrows).
  useEffect(() => {
    if (!previewAsset || previewUsesFormatViewer) return;
    const shellBridge = (window as RendererWindow).serpent?.shell;
    if (!shellBridge?.onSwipe) return;
    return shellBridge.onSwipe((direction) => {
      if (direction === "left") {
        if (previewIndex >= 0 && previewIndex < visibleAssets.length - 1) {
          navigateAssetPreview(visibleAssets[previewIndex + 1]!);
        }
        return;
      }
      if (direction === "right") {
        if (previewIndex > 0) {
          navigateAssetPreview(visibleAssets[previewIndex - 1]!);
        }
      }
    });
  }, [
    navigateAssetPreview,
    previewAsset,
    previewIndex,
    previewUsesFormatViewer,
    visibleAssets,
  ]);

  // Serpent-oy07: sync BrowserWindow focus to document (native macOS traffic lights
  // dim on inactive via hiddenInset; renderer can mirror for shell chrome).
  useEffect(() => {
    const shellBridge = (window as RendererWindow).serpent?.shell;
    if (!shellBridge?.onWindowFocusChanged) return;
    const apply = (focused: boolean) => {
      document.documentElement.dataset.windowFocused = focused
        ? "true"
        : "false";
    };
    apply(document.hasFocus());
    return shellBridge.onWindowFocusChanged(apply);
  }, []);

  function workspaceTitle() {
    if (!library) return t("scope.workspace");
    if (showTagManagement) return t("scope.tagManagement");
    if (showPluginSidebarView) {
      return activePluginSidebarView
        ? resolvePluginViewTitle(activePluginSidebarView, locale)
        : t("scope.workspace");
    }
    if (showTrash) return t("scope.trash");
    if (activeTagId) {
      const tag = resolveTagScope(tags, activeTagId);
      return tag
        ? t("scope.tagNamed", { name: tag.name })
        : t("scope.tagFilter");
    }
    if (activeCollectionId) {
      const collection = collections.find(
        (x) => x.collectionId === activeCollectionId,
      );
      return collection
        ? t("scope.collectionNamed", { name: collection.name })
        : t("scope.collectionView");
    }
    if (activeSmartCollectionId) {
      const smart = smartCollections.find(
        (x) => x.collectionId === activeSmartCollectionId,
      );
      return smart
        ? t("scope.smartCollectionScope", { name: smart.name })
        : t("scope.smartCollections");
    }
    if (assetScope === "all") return t("scope.allAssets");
    if (assetScope === "root") return t("scope.rootFolder");
    return selectedFolder?.name ?? t("scope.workspace");
  }

  async function loadAiConfig(targetLibraryId?: string | null) {
    if (!api) return;
    const requestedLibraryId =
      targetLibraryId === undefined ? library?.libraryId : targetLibraryId ?? undefined;
    try {
      const result = await api.getAiConfig(
        requestedLibraryId ? { libraryId: requestedLibraryId } : undefined,
      );
      if (!result.ok) {
        setError(toMessage(result.error, t("toast.aiConfigLoadFailed"), locale));
        return;
      }
      setAiProfiles(result.value.profiles);
      updateAiActiveProfileId(result.value.activeProfileId);
      setAiProfileDraftId(result.value.activeProfileId);
      setAiProfileName(
        result.value.profiles.find((profile) => profile.id === result.value.activeProfileId)?.name ?? "",
      );
      setAiApiFormat(
        (result.value.apiFormat as AiApiFormat) ?? DEFAULT_AI_API_FORMAT,
      );
      setAiModel(result.value.model ?? DEFAULT_AI_MODELS[DEFAULT_AI_API_FORMAT]);
      setAiBaseUrl(result.value.baseUrl ?? "");
      setAiHasKey(result.value.hasKey);
      setAiDraftHasKey(result.value.hasKey);
      setLibraryAiBinding(
        requestedLibraryId ? (result.value.libraryBinding ?? null) : null,
      );
      setAiDraftConnectionState(result.value.hasKey ? "idle" : "disconnected");
      setAiDraftConnectionReason(undefined);
      setAiDescriptionEnabled(result.value.enabledFields.description);
      setAiTagsEnabled(result.value.enabledFields.tags);
      setAiRatingEnabled(result.value.enabledFields.rating);
      setAiForceExistingTags(result.value.analysisSettings.forceExistingTags);
      setAiAnalysisSettings(
        toWireAiAnalysisSettings(
          normalizeAiAnalysisSettings(result.value.analysisSettings),
        ),
      );
      const langs = result.value.languages as
        | Array<"zh-CN" | "en" | "ja" | "ko">
        | undefined;
      setAiLanguages(langs?.length ? [langs[0]!] : ["zh-CN"]);
      setAiConcurrencyLimit(result.value.concurrencyLimit);
      setAiMaxAnalysisImageEdgePx(result.value.maxAnalysisImageEdgePx);
      setAiAutoAnalyzeEnabled(result.value.autoAnalyzeEnabled);
      setAiDisclaimerAccepted(result.value.disclaimerAccepted);
      aiVerifiedFingerprintRef.current = null;
    } catch (caught) {
      setError(toMessage(caught, t("toast.aiConfigLoadFailed"), locale));
    }
  }

  const matchingDraftAiProfileId = useCallback((): string | undefined => {
    const profile = aiProfiles.find((item) => item.id === aiProfileDraftId);
    return profile?.hasCredential ? profile.id : undefined;
  }, [aiProfileDraftId, aiProfiles]);

  const testAiConnectionFromDialog = useCallback(async (): Promise<{
    success: boolean;
    reason?: string;
  }> => {
    const selectedProfile = aiProfiles.find((profile) => profile.id === aiProfileDraftId);
    const testsActiveStoredProfile = !aiApiKey.trim()
      && aiProfileDraftId !== null
      && aiProfileDraftId === aiActiveProfileId
      && selectedProfile?.hasCredential === true
      && selectedProfile.apiFormat === aiApiFormat
      && selectedProfile.model === aiModel.trim()
      && selectedProfile.baseUrl === aiBaseUrl.trim();
    if (!api) return { success: false, reason: t("aiConfig.testFailed") };
    if (!aiApiKey.trim() && !aiDraftHasKey) {
      setAiDraftConnectionState("disconnected");
      setAiDraftConnectionReason(t("aiConfig.testFailed"));
      aiVerifiedFingerprintRef.current = null;
      return { success: false, reason: t("aiConfig.testFailed") };
    }
    setAiDraftConnectionState("connecting");
    setAiDraftConnectionReason(undefined);
    if (testsActiveStoredProfile) {
      setAiConnectionState("connecting");
    }
    const storedProfileId = aiApiKey.trim()
      ? undefined
      : matchingDraftAiProfileId();
    const fingerprint = [
      aiApiFormat,
      aiModel.trim(),
      aiBaseUrl.trim(),
      aiApiKey.trim() || (aiDraftHasKey ? "__stored__" : ""),
    ].join("\u0001");
    const result = await api.testAiConnection({
      apiFormat: aiApiFormat,
      model: aiModel.trim(),
      ...(aiApiKey.trim() ? { apiKey: aiApiKey.trim() } : {}),
      baseUrl: aiBaseUrl.trim() || undefined,
      ...(storedProfileId ? { profileId: storedProfileId } : {}),
    });
    if (!result.ok) {
      const reason = toMessage(
        result.error,
        t("aiConfig.testFailed"),
        locale,
      );
      setAiDraftConnectionState("error");
      setAiDraftConnectionReason(reason);
      if (testsActiveStoredProfile) {
        setAiConnectionState("error");
      }
      aiVerifiedFingerprintRef.current = null;
      return { success: false, reason };
    }
    if (result.value.success) {
      setAiDraftConnectionState("connected");
      setAiDraftConnectionReason(undefined);
      if (testsActiveStoredProfile) {
        setAiConnectionState("connected");
      }
      aiVerifiedFingerprintRef.current = fingerprint;
      // Typed key is not on disk until save — only mark ready when stored.
      if (aiDraftHasKey || !aiApiKey.trim()) {
        setAiDraftHasKey(true);
        if (aiProfileDraftId === aiActiveProfileId) setAiHasKey(true);
      } else {
        // Probe OK with unsaved key: refresh from disk (still false until save).
        void api.getAiConfig().then((cfg) => {
          if (cfg.ok) setAiHasKey(cfg.value.hasKey);
        });
      }
      return { success: true };
    }
    const reason = result.value.reason ?? t("aiConfig.testFailed");
    setAiDraftConnectionState("error");
    setAiDraftConnectionReason(reason);
    if (testsActiveStoredProfile) {
      setAiConnectionState("error");
    }
    aiVerifiedFingerprintRef.current = null;
    return { success: false, reason };
  }, [
    aiApiFormat,
    aiApiKey,
    aiActiveProfileId,
    aiModel,
    aiBaseUrl,
    aiDraftHasKey,
    aiProfiles,
    aiProfileDraftId,
    matchingDraftAiProfileId,
    api,
    locale,
    t,
  ]);

  async function persistAiConfig(
    overrides: AiConfigPersistOverrides = {},
    options: {
      showNotice?: boolean;
      showError?: boolean;
      clearApiKeyDraft?: boolean;
      verifyConnection?: boolean;
    } = {},
  ): Promise<boolean> {
    const {
      showNotice = true,
      showError = true,
      clearApiKeyDraft = false,
      verifyConnection = false,
    } = options;
    if (!api) return false;
    const payload = buildAiConfigSetInput(aiConfigPersistDraftRef.current, overrides);
    aiConfigPersistDraftRef.current.analysisSettings = payload.analysisSettings;
    const result = await api.setAiConfig(payload);
    if (!result.ok) {
      if (showError) {
        setError(toMessage(result.error, t("toast.aiConfigSaveFailed"), locale));
      }
      return false;
    }
    if (clearApiKeyDraft) setAiApiKey("");
    if (showNotice) setNotice(t("toast.aiConfigSaved"));
    if (verifyConnection) {
      setAiSaveVerifying(true);
      try {
        await testAiConnectionFromDialog();
      } finally {
        setAiSaveVerifying(false);
      }
    }
    return true;
  }

  function updateAiAnalysisSettingsDraft(next: AiAnalysisSettingsWire) {
    setAiAnalysisSettings(next);
    aiConfigPersistDraftRef.current.analysisSettings = next;
  }

  function commitAiPreference(overrides: AiConfigPersistOverrides) {
    const draft = aiConfigPersistDraftRef.current;
    if (
      overrides.descriptionEnabled === undefined
      && overrides.tagsEnabled === undefined
      && overrides.ratingEnabled === undefined
      && overrides.forceExistingTags === undefined
      && overrides.languages === undefined
      && overrides.disclaimerAccepted === undefined
      && overrides.autoAnalyzeEnabled !== undefined
    ) {
      if (
        (overrides.autoAnalyzeEnabled && !draft.disclaimerAccepted)
        || overrides.autoAnalyzeEnabled === draft.autoAnalyzeEnabled
      ) {
        return;
      }
    }
    if (overrides.languages !== undefined) {
      const normalizedLanguages: AiLanguageId[] =
        overrides.languages.length > 0 ? [overrides.languages[0]!] : ["zh-CN"];
      setAiLanguages(normalizedLanguages);
      draft.languages = normalizedLanguages;
    }
    if (overrides.descriptionEnabled !== undefined) {
      setAiDescriptionEnabled(overrides.descriptionEnabled);
      draft.descriptionEnabled = overrides.descriptionEnabled;
    }
    if (overrides.tagsEnabled !== undefined) {
      setAiTagsEnabled(overrides.tagsEnabled);
      draft.tagsEnabled = overrides.tagsEnabled;
    }
    if (overrides.ratingEnabled !== undefined) {
      setAiRatingEnabled(overrides.ratingEnabled);
      draft.ratingEnabled = overrides.ratingEnabled;
    }
    if (overrides.forceExistingTags !== undefined) {
      const nextForce = overrides.forceExistingTags;
      setAiForceExistingTags(nextForce);
      draft.forceExistingTags = nextForce;
      const nextAnalysisSettings = {
        ...draft.analysisSettings,
        forceExistingTags: nextForce,
      };
      updateAiAnalysisSettingsDraft(nextAnalysisSettings);
    }
    if (overrides.disclaimerAccepted !== undefined) {
      setAiDisclaimerAccepted(overrides.disclaimerAccepted);
      draft.disclaimerAccepted = overrides.disclaimerAccepted;
      if (!overrides.disclaimerAccepted) {
        setAiAutoAnalyzeEnabled(false);
        draft.autoAnalyzeEnabled = false;
      }
    }
    if (overrides.autoAnalyzeEnabled !== undefined && draft.disclaimerAccepted) {
      setAiAutoAnalyzeEnabled(overrides.autoAnalyzeEnabled);
      draft.autoAnalyzeEnabled = overrides.autoAnalyzeEnabled;
    }
    void persistAiConfig(overrides);
  }

  function commitAiMaxAnalysisImageEdgePx(value: number) {
    setAiMaxAnalysisImageEdgePx(value);
    aiConfigPersistDraftRef.current.maxAnalysisImageEdgePx = value;
    void persistAiConfig({ maxAnalysisImageEdgePx: value });
  }

  function commitAiConcurrencyLimit(value: number) {
    setAiConcurrencyLimit(value);
    aiConfigPersistDraftRef.current.concurrencyLimit = value;
    void persistAiConfig({ concurrencyLimit: value });
  }

  function commitAiAnalysisSettingsPatch(
    patch: Partial<AiAnalysisSettingsWire>,
  ) {
    const next = toWireAiAnalysisSettings(
      normalizeAiAnalysisSettings({
        ...aiConfigPersistDraftRef.current.analysisSettings,
        ...patch,
        forceExistingTags: aiConfigPersistDraftRef.current.forceExistingTags,
      }),
    );
    updateAiAnalysisSettingsDraft(next);
    void persistAiConfig({ analysisSettings: next });
  }

  async function saveAiConfig() {
    if (!api || !aiModel.trim()) return;
    const apiKey = aiApiKey.trim();
    const profileName = aiProfileName.trim() || t("aiConfig.newProfileName");
    const saved = await saveAiConfigAndPreferences(
      api,
      {
        profileDraftId: aiProfileDraftId,
        profileName,
        apiFormat: aiApiFormat,
        model: aiModel.trim(),
        baseUrl: aiBaseUrl.trim(),
        apiKey,
      },
      aiConfigPersistDraftRef.current,
    );
    if (!saved.ok) {
      setError(toMessage(saved.error, t("toast.aiConfigSaveFailed"), locale));
      return;
    }
    setAiProfileDraftId(saved.profile.id);
    setAiProfileName(profileName);
    setAiApiKey("");
    setAiDraftHasKey(aiDraftHasKey || Boolean(apiKey));
    if (saved.profile.id === aiActiveProfileId) {
      setAiHasKey(aiDraftHasKey || Boolean(apiKey));
    }
    setAiDraftConnectionState("idle");
    setAiDraftConnectionReason(undefined);
    aiVerifiedFingerprintRef.current = null;
    setNotice(t("toast.aiConfigSaved"));
    if (saved.profile.id === aiActiveProfileId) {
      setAiConnectionState("idle");
      aiAutoConnectAttemptedRef.current = false;
    }

    const previousActiveProfileId = aiActiveProfileId;
    const activeLibraryId = library?.libraryId;
    const refreshed = await api.getAiConfig(
      activeLibraryId ? { libraryId: activeLibraryId } : undefined,
    );
    if (refreshed.ok) {
      setAiProfiles(refreshed.value.profiles);
      updateAiActiveProfileId(refreshed.value.activeProfileId);
      setAiHasKey(refreshed.value.hasKey);
      if (activeLibraryId) {
        setLibraryAiBinding(refreshed.value.libraryBinding ?? null);
      }
      updateAiAnalysisSettingsDraft(
        toWireAiAnalysisSettings(
          normalizeAiAnalysisSettings(refreshed.value.analysisSettings),
        ),
      );
      if (
        refreshed.value.activeProfileId === saved.profile.id
        && previousActiveProfileId !== saved.profile.id
      ) {
        setAiConnectionState("idle");
        aiAutoConnectAttemptedRef.current = false;
      }
      const matchedProfile = refreshed.value.profiles.find(
        (profile) => profile.id === saved.profile.id,
      );
      if (matchedProfile) setAiDraftHasKey(matchedProfile.hasCredential);
    }
  }

  function beginNewAiProfile() {
    setAiProfileDraftId(null);
    setAiProfileName(t("aiConfig.newProfileName"));
    setAiApiKey("");
    setAiDraftHasKey(false);
    setAiDraftConnectionState("disconnected");
    setAiDraftConnectionReason(undefined);
    aiVerifiedFingerprintRef.current = null;
  }

  function selectAiProfile(id: string) {
    if (!id) {
      beginNewAiProfile();
      return;
    }
    const profile = aiProfiles.find((item) => item.id === id);
    if (!profile) return;
    setAiProfileDraftId(profile.id);
    setAiProfileName(profile.name);
    setAiApiFormat(profile.apiFormat);
    setAiModel(profile.model);
    setAiBaseUrl(profile.baseUrl);
    setAiApiKey("");
    setAiDraftHasKey(profile.hasCredential);
    setAiDraftConnectionState("idle");
    setAiDraftConnectionReason(undefined);
    aiVerifiedFingerprintRef.current = null;
  }

  async function activateAiProfile(id: string) {
    if (!api) return;
    const result = await api.activateAiProfile({ id });
    if (!result.ok) {
      setError(toMessage(result.error, t("toast.aiConfigSaveFailed"), locale));
      return;
    }
    setAiApiKey("");
    setAiConnectionState("idle");
    aiAutoConnectAttemptedRef.current = false;
    await loadAiConfig(library?.libraryId ?? null);
  }

  async function removeAiProfile(id: string) {
    if (!api) return;
    if (!(await requestConfirmation(t("aiConfig.deleteProfileConfirm"), true))) return;
    const result = await api.deleteAiProfile({ id });
    if (!result.ok) {
      setError(toMessage(result.error, t("toast.aiConfigSaveFailed"), locale));
      return;
    }
    setAiApiKey("");
    await loadAiConfig(library?.libraryId ?? null);
  }

  async function clearAiProfileCredential() {
    if (!api || !aiProfileDraftId) return;
    if (!(await requestConfirmation(t("aiConfig.clearApiKeyConfirm"), true))) return;
    const result = await api.saveAiProfile({
      id: aiProfileDraftId,
      name: aiProfileName.trim(),
      apiFormat: aiApiFormat,
      model: aiModel.trim(),
      baseUrl: aiBaseUrl.trim(),
      clearCredential: true,
    });
    if (!result.ok) {
      setError(toMessage(result.error, t("toast.aiConfigSaveFailed"), locale));
      return;
    }
    setAiApiKey("");
    setAiDraftHasKey(false);
    setAiDraftConnectionState("disconnected");
    setAiDraftConnectionReason(undefined);
    const activeLibraryId = library?.libraryId;
    const refreshed = await api.getAiConfig(
      activeLibraryId ? { libraryId: activeLibraryId } : undefined,
    );
    if (refreshed.ok) {
      setAiProfiles(refreshed.value.profiles);
      updateAiActiveProfileId(refreshed.value.activeProfileId);
      setAiHasKey(refreshed.value.hasKey);
      if (activeLibraryId) {
        setLibraryAiBinding(refreshed.value.libraryBinding ?? null);
      }
    }
  }

  useEffect(() => {
    const aiSettingsOpen =
      appSettingsOpen && appSettingsCategory === "ai";
    if (!aiSettingsOpen) {
      aiAutoConnectAttemptedRef.current = false;
      return;
    }
    if (!aiHasKey || aiAutoConnectAttemptedRef.current
      || aiProfileDraftId !== aiActiveProfileId) return;
    aiAutoConnectAttemptedRef.current = true;
    void testAiConnectionFromDialog();
  }, [
    appSettingsOpen,
    appSettingsCategory,
    aiHasKey,
    aiActiveProfileId,
    aiProfileDraftId,
    testAiConnectionFromDialog,
  ]);

  useEffect(() => {
    if (!appSettingsOpen || appSettingsCategory !== "ai") return;
    void loadAiConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when AI settings surface opens
  }, [appSettingsOpen, appSettingsCategory]);

  useEffect(() => {
    if (!librarySettingsOpen || !api || !library) return;
    const libraryId = library.libraryId;
    void api.getGitignore({ libraryId }).then((gitignoreResult) => {
      if (libraryRef.current?.libraryId !== libraryId) return;
      if (gitignoreResult.ok) setGitignoreContent(gitignoreResult.value.content);
    });
  }, [librarySettingsOpen, api, library]);

  const activeLibraryAiBinding =
    library?.libraryId && libraryAiBinding?.libraryId === library.libraryId
      ? libraryAiBinding
      : null;
  const effectiveLibraryAiHasKey = activeLibraryAiBinding
    ? activeLibraryAiBinding.hasKey
    : aiHasKey;

  const probeStoredAiConnection = useCallback(async () => {
    const generation = ++aiConnectionProbeGenerationRef.current;
    const capturedLibraryId = library?.libraryId ?? null;
    const capturedProfileId = activeLibraryAiBinding
      ? activeLibraryAiBinding.resolvedProfileId
      : aiActiveProfileId;
    const isCurrentProbe = () => {
      if ((libraryRef.current?.libraryId ?? null) !== capturedLibraryId) {
        return false;
      }
      if (activeLibraryAiBinding) {
        return generation === aiConnectionProbeGenerationRef.current;
      }
      return isCurrentAiConnectionProbe({
        capturedGeneration: generation,
        latestGeneration: aiConnectionProbeGenerationRef.current,
        capturedProfileId,
        activeProfileId: aiActiveProfileIdRef.current,
      });
    };
    if (!api) return;
    if (!shouldRunAiConnectionHeartbeat(effectiveLibraryAiHasKey)) {
      setAiConnectionState("disconnected");
      aiVerifiedFingerprintRef.current = null;
      return;
    }
    setAiConnectionState((prev) =>
      prev === "connected" || prev === "connecting" ? prev : "connecting",
    );
    const cfg = await api.getAiConfig(
      capturedLibraryId ? { libraryId: capturedLibraryId } : undefined,
    );
    if (!isCurrentProbe()) return;
    if (!cfg.ok) {
      setAiConnectionState("disconnected");
      aiVerifiedFingerprintRef.current = null;
      return;
    }
    const targetBinding = capturedLibraryId ? cfg.value.libraryBinding ?? null : null;
    const targetHasKey = targetBinding ? targetBinding.hasKey : cfg.value.hasKey;
    const targetApiFormat = targetBinding ? targetBinding.apiFormat : cfg.value.apiFormat;
    const targetModel = targetBinding ? targetBinding.model : cfg.value.model;
    const targetBaseUrl = targetBinding ? targetBinding.baseUrl : cfg.value.baseUrl;
    const targetProfileId = targetBinding
      ? targetBinding.resolvedProfileId
      : cfg.value.activeProfileId;
    if (!targetHasKey || !targetApiFormat || !targetModel) {
      setAiConnectionState("disconnected");
      aiVerifiedFingerprintRef.current = null;
      return;
    }
    if (targetProfileId !== capturedProfileId) return;
    const result = await api.testAiConnection({
      apiFormat: targetApiFormat,
      model: targetModel,
      baseUrl: targetBaseUrl.trim() || undefined,
      ...(targetProfileId ? { profileId: targetProfileId } : {}),
    });
    if (!isCurrentProbe()) return;
    if (!result.ok) {
      setAiConnectionState("error");
      aiVerifiedFingerprintRef.current = null;
      return;
    }
    if (result.value.success) {
      setAiConnectionState("connected");
      aiVerifiedFingerprintRef.current = [
        targetApiFormat,
        targetModel.trim(),
        targetBaseUrl.trim(),
        "__stored__",
      ].join("\u0001");
      return;
    }
    setAiConnectionState("error");
    aiVerifiedFingerprintRef.current = null;
  }, [
    api,
    aiActiveProfileId,
    activeLibraryAiBinding,
    effectiveLibraryAiHasKey,
    library?.libraryId,
  ]);

  useEffect(() => {
    if (!shouldRunAiConnectionHeartbeat(effectiveLibraryAiHasKey)) {
      return;
    }
    queueMicrotask(() => {
      void probeStoredAiConnection();
    });
    const timer = window.setInterval(() => {
      void probeStoredAiConnection();
    }, AI_CONNECTION_HEARTBEAT_MS);
    const onFocus = () => {
      void probeStoredAiConnection();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [effectiveLibraryAiHasKey, probeStoredAiConnection]);

  async function fetchAiModelsFromDialog(): Promise<{
    models: string[];
    reason?: string;
  }> {
    if (!api) return { models: [], reason: t("aiConfig.fetchModelsFailed") };
    if (!aiApiKey.trim() && !aiDraftHasKey) {
      return { models: [], reason: t("aiConfig.fetchModelsFailed") };
    }
    const storedProfileId = aiApiKey.trim()
      ? undefined
      : matchingDraftAiProfileId();
    const result = await api.listAiModels({
      apiFormat: aiApiFormat,
      ...(aiApiKey.trim() ? { apiKey: aiApiKey.trim() } : {}),
      baseUrl: aiBaseUrl.trim() || undefined,
      ...(storedProfileId ? { profileId: storedProfileId } : {}),
    });
    if (!result.ok) {
      return {
        models: [],
        reason: toMessage(
          result.error,
          t("aiConfig.fetchModelsFailed"),
          locale,
        ),
      };
    }
    return {
      models: result.value.models,
      reason: result.value.reason,
    };
  }

  async function handleAnalyzeClick(
    assetId = selectedAssetId,
    batchIds?: readonly string[],
  ) {
    if (!aiAnalysisEnabled) {
      setNotice(t("aiConfig.disabledNote"));
      return;
    }
    if (!api || !library) {
      setError(t("toast.aiAnalyzeFailed"));
      return;
    }
    const targetIds = [
      ...new Set(
        (batchIds && batchIds.length > 0
          ? batchIds
          : assetId
            ? [assetId]
            : []
        ).filter(Boolean),
      ),
    ] as string[];
    if (targetIds.length === 0) {
      setError(t("toast.aiAnalyzeNoAsset"));
      return;
    }
    if (activeLibraryAiBinding?.bindingStatus === "missing_profile") {
      setError(
        t("toast.aiLibraryProfileMissing", {
          name:
            activeLibraryAiBinding.boundProfileHint ||
            activeLibraryAiBinding.settings.modelConfig?.profileNameHint ||
            t("settings.libraryAi.unnamedProfile"),
        }),
      );
      return;
    }
    if (!effectiveLibraryAiHasKey) {
      setError(t("command.reason.aiNotConfigured"));
      void loadAiConfig(library.libraryId);
      return;
    }
    let counterBaseline = {
      succeeded: aiJobs?.succeeded ?? 0,
      failed: aiJobs?.failed ?? 0,
    };
    try {
      const status = await api.getAiJobStatus({ libraryId: library.libraryId });
      if (status.ok) {
        setAiJobs(status.value);
        counterBaseline = {
          succeeded: status.value.succeeded,
          failed: status.value.failed,
        };
        notifyAiConnectionBatchStarted(status.value.jobs);
      } else {
        notifyAiConnectionBatchStarted(aiJobs?.jobs ?? []);
      }
    } catch {
      notifyAiConnectionBatchStarted(aiJobs?.jobs ?? []);
    }
    try {
      const result = await api.analyzeAssets({
        libraryId: library.libraryId,
        assetIds: targetIds,
      });
      if (!result.ok) {
        setError(toMessage(result.error, t("toast.aiAnalyzeFailed"), locale));
        return;
      }
      const jobIds = result.value.jobIds;
      const skippedCount = result.value.skippedAssetIds.length;
      if (jobIds.length === 0) {
        if (skippedCount > 0) {
          // 全部跳过（已有分析结果）——8-09 WIP 恢复：跳过不是失败
          setNotice(t("toast.aiAnalyzeSkippedBatch", { count: skippedCount }));
        } else {
          setError(t("toast.aiAnalyzeFailed"));
        }
        return;
      }
      aiBatchStatusRequestRef.current++;
      aiBatchJobIdsRef.current = jobIds;
      aiBatchSkippedCountRef.current = skippedCount;
      lastAiBatchJobIdsRef.current = jobIds;
      analyzingAssetIdRef.current = targetIds[0] ?? null;
      lastAiBatchAssetIdRef.current = analyzingAssetIdRef.current;
      analyzingBatchSizeRef.current = jobIds.length + skippedCount;
      aiBatchKnownJobsRef.current = [];
      aiBatchCounterBaselineRef.current = counterBaseline;
      setAiBatchProgress(
        computeAiBatchProgressForJobs(jobIds, [], { skipped: skippedCount }),
      );
      flushSync(() => {
        aiAnalyzingRef.current = true;
        setAiAnalyzing(true);
        setAiProgressBannerVisible(true);
      });
      // Live progress comes from ai.progress events. A status RPC here would
      // sit behind ai.process-queue and freeze the banner at 0/total.
    } catch (caught) {
      setError(toMessage(caught, t("toast.aiAnalyzeFailed"), locale));
    }
  }

  async function handleClearAiContent(assetIds: string[]) {
    if (!api || !library || assetIds.length === 0) return;
    // Product brief: batch clear requires confirmation (UI gate; worker only
    // enforces confirm for folder/library scopes).
    if (
      assetIds.length > 1 &&
      !await requestConfirmation(
        t("toast.aiContentClearConfirm", { count: String(assetIds.length) }),
      )
    ) {
      return;
    }
    if (libraryRef.current?.libraryId !== library.libraryId) return;
    try {
      const result = await api.clearAiContent({
        libraryId: library.libraryId,
        scope: { kind: "asset", assetIds },
        confirm: assetIds.length > 1,
      });
      if (!result.ok) {
        setError(
          toMessage(result.error, t("toast.aiContentClearFailed"), locale),
        );
        return;
      }
      if (
        selectedAssetId &&
        assetIds.includes(selectedAssetId)
      ) {
        setAiContent(null);
      }
      // Toast + list refresh also arrive via onAiCleared.
    } catch (caught) {
      setError(toMessage(caught, t("toast.aiContentClearFailed"), locale));
    }
  }

  async function loadMediaJobs(quiet = false) {
    if (!api || !library) return;
    if (!quiet) setMediaJobsLoading(true);
    try {
      const result = await api.listMediaJobs({
        libraryId: library.libraryId,
        limit: MEDIA_JOB_LIST_PAGE_SIZE,
      });
      if (!result.ok) {
        if (!quiet) setError(toMessage(result.error, t("toast.mediaJobsLoadFailed"), locale));
        return;
      }
      setMediaJobs(replaceMediaJobListPage(result.value));
    } catch {
      if (!quiet) setError(t("toast.mediaJobsLoadNoResponse"));
    } finally {
      if (!quiet) setMediaJobsLoading(false);
    }
  }
  loadMediaJobsRef.current = loadMediaJobs;

  async function loadMoreMediaJobs() {
    if (!api || !library || !mediaJobs?.nextCursor || mediaJobs.hasMore !== true) return;
    try {
      const result = await api.listMediaJobs({
        libraryId: library.libraryId,
        cursor: mediaJobs.nextCursor,
        limit: MEDIA_JOB_LIST_PAGE_SIZE,
      });
      if (!result.ok) {
        setError(toMessage(result.error, t("toast.mediaJobsLoadFailed"), locale));
        return;
      }
      setMediaJobs((current) => appendMediaJobListPage(current, result.value));
    } catch {
      setError(t("toast.mediaJobsLoadNoResponse"));
    }
  }

  async function loadAiJobs(quiet = false) {
    if (!api || !library) return;
    if (!quiet) setMediaJobsLoading(true);
    try {
      const result = await api.getAiJobStatus({ libraryId: library.libraryId });
      if (!result.ok) {
        if (!quiet) setError(toMessage(result.error, t("toast.aiJobsLoadFailed"), locale));
        return;
      }
      setAiJobs(result.value);
    } catch {
      if (!quiet) setError(t("toast.aiJobsLoadNoResponse"));
    } finally {
      if (!quiet) setMediaJobsLoading(false);
    }
  }

  function finishTrackedAiBatch(
    progress: AiBatchProgressSnapshot,
    jobs: ReadonlyArray<{ status: string; errorCode?: string | null }>,
  ): void {
    if (aiBatchJobIdsRef.current.length === 0) return;
    aiBatchJobIdsRef.current = [];
    aiBatchKnownJobsRef.current = [];
    aiBatchStatusRequestRef.current++;
    const pendingAssetId = analyzingAssetIdRef.current;
    const batchSize = analyzingBatchSizeRef.current;
    aiAnalyzingRef.current = false;
    analyzingAssetIdRef.current = null;
    analyzingBatchSizeRef.current = 0;
    setAiAnalyzing(false);
    setAiBatchProgress(null);

    const detail = summarizeAiFailureCodes(
      collectRecentAiFailureCodes(
        jobs.map((job) => ({ status: job.status, errorCode: job.errorCode ?? null })),
      ),
      locale,
    );
    const showTotalFailure = () => {
      showBlockingError(
        t("dialog.aiAnalyzeFailure.title"),
        detail
          ? t("toast.aiAnalyzeFailedDetail", { detail })
          : t("toast.aiAnalyzeFailed"),
      );
    };
    const showSingleFailure = () => {
      setError(
        detail
          ? t("toast.aiAnalyzeFailedDetail", { detail })
          : t("toast.aiAnalyzeFailed"),
        {
          action: {
            label: t("toast.viewDetails"),
            onAction: () => {
              void openMediaJobs();
            },
          },
          secondaryAction: {
            label: t("toast.retry"),
            onAction: () => {
              void controlAiJobs("retry");
            },
          },
        },
      );
    };

    const failedOutcomes = progress.failed;
    if (failedOutcomes > 0) {
      if (progress.succeeded === 0 && progress.cancelled === 0) {
        if (pendingAssetId && batchSize <= 1) showSingleFailure();
        else showTotalFailure();
      } else {
        setNotice(
          t("toast.aiAnalyzeDoneBatch", {
            succeeded: progress.succeeded,
            failed: failedOutcomes,
          }) +
            (progress.skipped > 0
              ? t("toast.aiAnalyzeSkippedSuffix", { count: progress.skipped })
              : "") +
            (detail ? ` ${detail}` : ""),
          {
            action: {
              label: t("toast.viewDetails"),
              onAction: () => {
                void openMediaJobs();
              },
            },
            secondaryAction: {
              label: t("toast.retry"),
              onAction: () => {
                void controlAiJobs("retry");
              },
            },
          },
        );
      }
    } else if (progress.cancelled > 0) {
      setNotice(t("toast.aiAnalyzeStopped"));
    } else if (batchSize > 1) {
      setNotice(
        t("toast.aiAnalyzeDoneBatch", {
          succeeded: progress.succeeded,
          failed: 0,
        }) +
          (progress.skipped > 0
            ? t("toast.aiAnalyzeSkippedSuffix", { count: progress.skipped })
            : ""),
        {
          action: {
            label: t("toast.viewDetails"),
            onAction: () => {
              void openMediaJobs();
            },
          },
        },
      );
    } else if (batchSize > 0) {
      setNotice(t("toast.aiAnalyzeDone"));
    }
    void reloadCurrentContentRef.current();
  }

  function applyLiveAiProgress(event: {
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    changedJobs?: AiProgressJobUpdate[];
  }): void {
    if (!aiAnalyzingRef.current) return;
    const jobIds = aiBatchJobIdsRef.current;
    if (jobIds.length === 0) return;
    const applied = progressFromAiProgressEvent({
      jobIds,
      knownJobs: aiBatchKnownJobsRef.current,
      changedJobs: event.changedJobs,
      skipped: aiBatchSkippedCountRef.current,
      baseline: aiBatchCounterBaselineRef.current,
      counters: event,
    });
    aiBatchKnownJobsRef.current = applied.knownJobs;
    setAiBatchProgress(applied.progress);
    if (applied.progress.done >= applied.progress.batchTotal) {
      finishTrackedAiBatch(applied.progress, applied.knownJobs);
    }
  }

  async function refreshAiBatchStatus() {
    if (!api || !library) return;
    const jobIds = aiBatchJobIdsRef.current;
    if (jobIds.length === 0) return;
    const requestNumber = ++aiBatchStatusRequestRef.current;
    try {
      const result = await api.getAiJobStatus({
        libraryId: library.libraryId,
        jobIds,
      });
      if (
        !result.ok ||
        requestNumber !== aiBatchStatusRequestRef.current ||
        aiBatchJobIdsRef.current !== jobIds
      ) {
        return;
      }
      const progress = computeAiBatchProgressForJobs(jobIds, result.value.jobs, {
        skipped: aiBatchSkippedCountRef.current,
      });
      aiBatchKnownJobsRef.current = result.value.jobs
        .filter((job) => jobIds.includes(job.jobId))
        .map((job) => ({
          jobId: job.jobId,
          status: job.status,
          errorCode: job.errorCode,
        }));
      setAiBatchProgress(progress);
      if (progress.done < progress.batchTotal) return;
      finishTrackedAiBatch(progress, result.value.jobs);
    } catch {
      // A transient status query must not finish or miscount an active batch;
      // the next progress event will retry this refresh.
    }
  }
  refreshAiBatchStatusRef.current = () => {
    void refreshAiBatchStatus();
  };
  applyLiveAiProgressRef.current = applyLiveAiProgress;

  useEffect(() => {
    // Serpent-e97c00: one bounded, coalesced fallback stream per open library.
    // Worker events stay the primary source; this only catches missed ones, and
    // it never queues a second request for a kind that is already in flight —
    // a Worker blocked for 30 seconds can therefore not accumulate 30 requests.
    if (!api || !library) return;
    const libraryId = library.libraryId;
    const mediaActive = (value: { queued?: number; running?: number } | null) =>
      (value?.queued ?? 0) + (value?.running ?? 0) > 0;
    const aiActive = (value: AiJobStatus | null) =>
      (value?.queued ?? 0) + (value?.running ?? 0) > 0;
    const coordinator = new JobStatusCoordinator({
      probes: {
        media: async () => {
          const result = await api.getMediaJobSummary({ libraryId });
          return result.ok ? { value: result.value, active: mediaActive(result.value) } : null;
        },
        ai: async () => {
          const result = await api.getAiJobStatus({ libraryId });
          return result.ok ? { value: result.value, active: aiActive(result.value) } : null;
        },
        plugin: async () => {
          const result = await api.listPluginJobs({ libraryId });
          return result.ok
            ? { value: result.value, active: hasActivePluginJobs(result.value) }
            : null;
        },
      },
      onResult: (kind, value) => {
        if (kind === "media") {
          setMediaJobs((current) => applyMediaJobSummary(current, value as MediaJobSummarySnapshot));
        }
        else if (kind === "ai") setAiJobs(value as AiJobStatus);
        else setPluginJobs(value as PluginJobStatus);
        // Diagnostics for the performance benchmark; counts only, no identifiers.
        (
          globalThis as unknown as { __serpentJobStatusStats?: unknown }
        ).__serpentJobStatusStats = coordinator.stats();
      },
      onSettled: (kind) => {
        if (kind === "media") setMediaJobsLoading(false);
      },
    });
    jobStatusCoordinatorRef.current = coordinator;
    coordinator.setHidden(document.hidden);
    coordinator.start();
    // A hidden window keeps its last known task state instead of polling.
    const onVisibilityChange = () => coordinator.setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      coordinator.stop();
      if (jobStatusCoordinatorRef.current === coordinator) {
        jobStatusCoordinatorRef.current = null;
      }
    };
  }, [api, library]);

  useEffect(() => {
    // Opening the panel tightens the cadence and re-enables event-driven
    // refreshes; closing it drops browsing back to the slow fallback so the
    // canvas does not pay for status queries it never displays. The first list
    // page is loaded from the open handler, not from this effect.
    mediaJobsOpenRef.current = mediaJobsOpen;
    jobStatusCoordinatorRef.current?.setPanelOpen(mediaJobsOpen);
    jobStatusCoordinatorRef.current?.setEventDrivenQueries(mediaJobsOpen);
  }, [mediaJobsOpen]);

  useEffect(() => {
    // Plugin work announces completion; treat it as a status change instead of
    // waiting for the next fallback tick.
    const onPluginCommandCompleted = (event: Event) => {
      const detail = (event as CustomEvent<{ libraryId?: string }>).detail;
      if (!detail?.libraryId || detail.libraryId === library?.libraryId) {
        jobStatusCoordinatorRef.current?.noteActivity("plugin");
      }
    };
    window.addEventListener("serpent:plugin-command-completed", onPluginCommandCompleted);
    return () => {
      window.removeEventListener("serpent:plugin-command-completed", onPluginCommandCompleted);
    };
  }, [library]);

  async function controlMediaJobs(
    action: "pause" | "resume" | "cancel" | "retry",
    jobIds?: string[],
  ) {
    if (!api || !library) return;
    try {
      const result =
        action === "pause"
          ? await api.pauseMediaJobs({ libraryId: library.libraryId, jobIds })
          : action === "resume"
            ? await api.resumeMediaJobs({
                libraryId: library.libraryId,
                jobIds,
              })
            : action === "cancel"
              ? await api.cancelMediaJobs({
                  libraryId: library.libraryId,
                  jobIds,
                })
              : await api.retryMediaJobs({
                  libraryId: library.libraryId,
                  jobIds: jobIds ?? [],
                });
      if (!result.ok) {
        setError(toMessage(result.error, t("toast.mediaJobsOpFailed"), locale));
        return;
      }
      await loadMediaJobs(true);
    } catch {
      setError(t("toast.mediaJobsOpNoResponse"));
    }
  }

  async function controlAiJobs(
    action: "pause" | "resume" | "cancel" | "retry",
    jobIds?: string[],
  ) {
    if (!api || !library) return;
    try {
      const result =
        action === "pause"
          ? await api.pauseAiJobs({ libraryId: library.libraryId, jobIds })
          : action === "resume"
            ? await api.resumeAiJobs({ libraryId: library.libraryId, jobIds })
            : action === "cancel"
              ? await api.cancelAiJobs({ libraryId: library.libraryId, jobIds })
              : await api.retryAiJobs({
                  libraryId: library.libraryId,
                  jobIds: jobIds ?? [],
                });
      if (!result.ok) {
        setError(toMessage(result.error, t("toast.aiJobsOpFailed"), locale));
        return;
      }
      if (action === "cancel") {
        const activeJobIds = aiBatchJobIdsRef.current;
        const affectsActiveBatch = cancellationAffectsAiBatch(activeJobIds, jobIds);
        if (!jobIds) {
          // The workspace Stop control cancels the whole queue, including the
          // active batch. A panel action with explicit ids must not erase
          // unrelated or partially cancelled batch tracking.
          aiBatchJobIdsRef.current = [];
          aiBatchSkippedCountRef.current = 0;
          aiBatchKnownJobsRef.current = [];
          lastAiBatchJobIdsRef.current = [];
          lastAiBatchAssetIdRef.current = null;
          aiBatchStatusRequestRef.current++;
          aiAnalyzingRef.current = false;
          analyzingAssetIdRef.current = null;
          analyzingBatchSizeRef.current = 0;
          setAiAnalyzing(false);
          setAiBatchProgress(null);
          setNotice(t("toast.aiAnalyzeStopped"));
        } else if (affectsActiveBatch) {
          // Keep the full ID set: the next status refresh records cancelled
          // jobs alongside any remaining success/failure outcomes.
          void refreshAiBatchStatus();
        }
      }
      await loadAiJobs(true);
    } catch {
      setError(t("toast.aiJobsOpNoResponse"));
    }
  }
  controlAiJobsRef.current = controlAiJobs;

  const workerUndoTopId = operationHistory?.undoTop?.historyEntryId ?? null;
  const canUndoSelection = canUndoBrowseSelection(
    browseSelectionHistory,
    workerUndoTopId,
  );
  const canRedoSelection = canRedoBrowseSelection(
    browseSelectionHistory,
    workerUndoTopId,
  );
  const mainMenuSections = buildMainMenuSections({
    locale,
    platform: SHORTCUT_PLATFORM,
    state: {
      libraryOpen: Boolean(library),
      busy,
      hasUndoableOperation: editableTextFocused
        || canUndoSelection
        || (operationHistory?.undoTop !== null && operationHistory?.undoTop !== undefined),
      hasRedoableOperation: editableTextFocused
        || canRedoSelection
        || (operationHistory?.redoTop !== null && operationHistory?.redoTop !== undefined),
      undoLabel: canUndoSelection
        ? t("shell.mainMenuUndoSelection")
        : operationHistory?.undoTop === null || operationHistory?.undoTop === undefined
          ? undefined
          : t("shell.mainMenuUndoCount", { count: operationHistory.undoTop.affectedCount }),
      redoLabel: canRedoSelection
        ? t("shell.mainMenuRedoSelection")
        : operationHistory?.redoTop === null || operationHistory?.redoTop === undefined
          ? undefined
          : t("shell.mainMenuRedoCount", { count: operationHistory.redoTop.affectedCount }),
      hasSelectedAssets: selectedAssetIds.length > 0,
      hasSelectedFolders: selectedFolderIds.some(id => folders.some(folder => folder.folderId === id)),
      hasPasteTarget: browsePasteDestination !== undefined,
      hasBrowseAssets: browseScopeAssetIds.length > 0,
      showMissingLinkedFiles,
      alwaysOnTop: windowAlwaysOnTop,
      isPrimaryWindow,
    },
    actions: {
      newWindow: () => void openLocationInNewWindow(null),
      toggleAlwaysOnTop: () => void toggleWindowAlwaysOnTop(),
      createLibrary: () => {
        if (!isPrimaryWindowRef.current) return;
        setDialogValue(t("shell.myLibrary"));
        setCreateLibraryPhase("form");
        setDialog("library");
      },
      openLibrary: () => {
        if (!isPrimaryWindowRef.current) return;
        setImportLibraryChooserOpen(false);
        void refreshRecentLibraries();
        setOpenLibraryChooserOpen(true);
      },
      closeLibrary: () => {
        if (!isPrimaryWindowRef.current) return;
        void closeLibrary();
      },
      removeLibrary: () => {
        if (!isPrimaryWindowRef.current) return;
        void removeLibrary();
      },
      deleteLibraryFromDisk: () => {
        if (!isPrimaryWindowRef.current) return;
        requestDeleteLibraryFromDisk();
      },
      importFiles: () => void importAssets("files"),
      importFolder: () => void importAssets("folder"),
      importLinkedFolder: () => void importFolderAsLinked(),
      pasteImage: () => void pasteClipboardImage(),
      importLibrary: () => {
        if (!isPrimaryWindowRef.current) return;
        setOpenLibraryChooserOpen(false);
        setImportLibraryChooserOpen(true);
      },
      exportLibrary: () => {
        if (!isPrimaryWindowRef.current) return;
        setExportDialogOpen(true);
      },
      openLibrarySettings: () => {
        if (!isPrimaryWindowRef.current) return;
        setAppSettingsOpen(false);
        setLibrarySettingsInitialCategory("general");
        setLibrarySettingsOpen(true);
      },
      toggleShowMissingLinkedFiles: () => {
        const next = !showMissingLinkedFiles;
        setShowMissingLinkedFiles(next);
        writeShowMissingLinkedFiles(next, globalThis.localStorage);
        const pending = shellApi?.setShowMissingLinkedFiles(next) ?? Promise.resolve();
        showMissingLinkedPublishRef.current = pending;
        void pending.then(() => {
          if (!library) return;
          void loadContent(library, assetScope, {
            trashMode: showTrash,
            discovery: currentQueryDefinition(),
            showIgnored: showIgnoredItems,
          });
        });
      },
      undo: () => void undoLastFileOp(),
      redo: () => void redoLastOperation(),
      cutSelection: () => {
        copyClipboardSelection("cut");
      },
      copySelection: () => {
        copyClipboardSelection("copy");
      },
      paste: () => {
        if (
          document.activeElement instanceof HTMLIFrameElement ||
          activePluginSidebarViewIdRef.current !== null ||
          previewUsesFormatViewerRef.current
        ) {
          return;
        }
        if (browsePasteDestination !== undefined) {
          dispatchClipboardPaste(browsePasteDestination);
        } else {
          void pasteClipboardImage({
            targetFolderId: managedImportTargetFolderIdRef.current,
            onNoClipboardImage: async () => {
              await tryOpenClipboardOnlineLink(managedImportTargetFolderIdRef.current ?? null);
            },
          });
        }
      },
      selectAll: () => void selectAllBrowseScope(),
      invertSelection: () => void invertBrowseScope(),
      clearSelection: clearAssetSelection,
      openSettings: () => {
        if (!isPrimaryWindowRef.current) return;
        setAppSettingsCategory("general");
        setAppSettingsOpen(true);
      },
      openBackgroundJobs: () => openMediaJobs(),
      toggleFullscreen: () => {
        void shellApi?.windowControl("fullscreen-toggle");
      },
      zoomIn: () => dispatchGlobalZoomMenuAction("in"),
      zoomOut: () => dispatchGlobalZoomMenuAction("out"),
      zoomReset: () => dispatchGlobalZoomMenuAction("reset"),
      openAppLog,
      openAbout,
      openReleaseNotes,
      openGitHub: () => {
        void shellApi?.openExternalUrl("https://github.com/dolag233/Serpent");
      },
      openOpenSourceLicenses: () => setOpenSourceLicensesOpen(true),
      revealAppLog,
      openScriptWorkbench: () => setScriptSandboxPreviewOpen(true),
    },
  });
  const mainMenuSectionsRef = useRef(mainMenuSections);
  mainMenuSectionsRef.current = mainMenuSections;

  // macOS keeps a native menu bar. Route its commands through the same
  // canonical renderer menu actions used by the Windows in-app menu so the
  // two platforms expose identical product functionality.
  useEffect(() => {
    if (!shellApi) return;
    const findMenuItem = (
      items: readonly MainMenuItem[],
      id: string,
    ): MainMenuItem | undefined => {
      for (const item of items) {
        if (item.id === id) return item;
        const nested = item.submenu === undefined
          ? undefined
          : findMenuItem(item.submenu, id);
        if (nested) return nested;
      }
      return undefined;
    };
    return shellApi.onApplicationMenuCommand(({ command, payload }) => {
      if (command === "edit.paste" && dispatchFocusedTagClipboardCommand("paste")) return;
      if (command === "window.toggle-side-panels") {
        const active = document.activeElement;
        const textInputFocused = active instanceof HTMLInputElement
          || active instanceof HTMLTextAreaElement
          || active instanceof HTMLSelectElement
          || (active instanceof HTMLElement && active.isContentEditable);
        if (!textInputFocused && !hasActiveModalDialog()) {
          const shouldOpen = !(
            sidePanelsOpenRef.current.leftOpen || sidePanelsOpenRef.current.rightOpen
          );
          setLeftOpen(shouldOpen);
          setRightOpen(shouldOpen);
        }
        return;
      }
      const currentMenuSections = mainMenuSectionsRef.current;
      const globalZoomAction = command === "canvas.zoom-in"
        ? "in"
        : command === "canvas.zoom-out"
          ? "out"
          : command === "canvas.zoom-reset"
            ? "reset"
            : null;
      if (globalZoomAction) {
        dispatchGlobalZoomMenuCommandIfAllowed(
          globalZoomAction,
          document.activeElement,
          hasActiveModalDialog(),
        );
        return;
      }
      const activeElement = document.activeElement;
      const isPluginViewActive = activeElement instanceof HTMLIFrameElement
        || activePluginSidebarViewIdRef.current !== null
        || previewUsesFormatViewerRef.current;
      if (
        isPluginViewActive &&
        (command === "edit.paste" || command === "edit.cut" || command === "edit.select-all")
      ) {
        if (!(activeElement instanceof HTMLIFrameElement)) {
          document.querySelector<HTMLIFrameElement>(
            ".plugin-sidebar-view-panel:not(.is-keepalive-hidden) iframe, .plugin-format-viewer-frame",
          )?.focus();
        }
        void shellApi.nativeEditCommand(
          command === "edit.paste"
            ? "paste"
            : command === "edit.cut"
              ? "cut"
              : "select-all",
        );
        return;
      }
      if (isPluginViewActive && command === "copy-selection") {
        return;
      }
      const textEditingFocused = activeElement instanceof HTMLInputElement
        || activeElement instanceof HTMLTextAreaElement
        || activeElement instanceof HTMLSelectElement
        || (activeElement instanceof HTMLElement && activeElement.isContentEditable);
      if (
        command === "window.toggle-fullscreen" &&
        (textEditingFocused || hasActiveModalDialog())
      ) return;
      if (command === 'edit.cut' && !textEditingFocused && readFocusedNavFolder(activeElement)?.locationKind === 'managed' &&
        !hasActiveModalDialog() && !previewAssetRef.current) {
        copyClipboardSelectionRef.current('cut');
        return;
      }
      if (textEditingFocused && command === "edit.cut") {
        void shellApi.nativeEditCommand("cut");
        return;
      }
      if (textEditingFocused && command === "edit.paste") {
        void shellApi.nativeEditCommand("paste");
        return;
      }
      if (textEditingFocused && command === "edit.select-all") {
        void shellApi.nativeEditCommand("select-all");
        return;
      }
      // Native 资源库 menu: open a recent library by path (same action the
      // in-app library switcher performs).
      if (command === "library.open-recent") {
        if (payload) void openRecentLibrary(payload);
        return;
      }
      if (command === "scripts.open-workbench") {
        currentMenuSections.find((section) => section.id === "scripts")?.onSelect?.();
        return;
      }
      if (command === "settings") {
        currentMenuSections.find((section) => section.id === "settings")?.onSelect?.();
        return;
      }
      const item = currentMenuSections.reduce<MainMenuItem | undefined>(
        (found, section) => found ?? findMenuItem(section.items ?? [], command),
        undefined,
      );
      // Serpent-q0b1: honor the same disabled state the Windows in-app menu
      // renders greyed out — a native macOS item stays clickable otherwise.
      if (item && !item.disabled) item.onSelect();
    });
  }, [shellApi, openRecentLibrary, setLeftOpen, setRightOpen]);

  useEffect(() => {
    if (!shellApi) return;
    for (const { command, enabled } of collectMainMenuCommandStates(mainMenuSections)) {
      shellApi.setApplicationMenuCommandEnabled(command, enabled);
    }
  }, [mainMenuSections, shellApi]);

  useEffect(() => {
    if (!shellApi) return;
    shellApi.setApplicationMenuCommandLabel(
      "edit.undo",
      canUndoSelection
        ? t("shell.mainMenuUndoSelection")
        : operationHistory?.undoTop === null || operationHistory?.undoTop === undefined
          ? t("shell.mainMenuUndo")
          : t("shell.mainMenuUndoCount", { count: operationHistory.undoTop.affectedCount }),
    );
    shellApi.setApplicationMenuCommandLabel(
      "edit.redo",
      canRedoSelection
        ? t("shell.mainMenuRedoSelection")
        : operationHistory?.redoTop === null || operationHistory?.redoTop === undefined
          ? t("shell.mainMenuRedo")
          : t("shell.mainMenuRedoCount", { count: operationHistory.redoTop.affectedCount }),
    );
    // Serpent-接管: the native menu accelerator must NOT intercept Cmd/Ctrl+Z
    // while a text field is focused — Chromium's native text undo/redo would
    // be swallowed. The item is only enabled for the business history outside
    // editable text (which is also what the in-app menu labels advertise).
    shellApi.setApplicationMenuCommandEnabled(
      "edit.undo",
      !editableTextFocused
        && (canUndoSelection || (operationHistory?.undoTop !== null && operationHistory?.undoTop !== undefined))
        && !busy,
    );
    shellApi.setApplicationMenuCommandEnabled(
      "edit.redo",
      !editableTextFocused
        && (canRedoSelection || (operationHistory?.redoTop !== null && operationHistory?.redoTop !== undefined))
        && !busy,
    );
    shellApi.setApplicationMenuCommandEnabled(
      "window.toggle-fullscreen",
      !isEditableTextTarget(document.activeElement)
        && !dialogFocusTrapActive
        && !hasActiveModalDialog(),
    );
  }, [busy, canRedoSelection, canUndoSelection, dialogFocusTrapActive, editableTextFocused, operationHistory, shellApi, t]);

  // Serpent-接管: Windows has no native menu bar (its accelerators are gone),
  // so the business undo/redo shortcuts live in the renderer. A focused text
  // field keeps Ctrl+Z/Ctrl+Shift+Z for Chromium's native text undo/redo.
  useEffect(() => {
    if (!IS_WINDOWS_PLATFORM) return;
    const onUndoRedoKeyDown = (event: KeyboardEvent) => {
      if (editableTextFocused || busy) return;
      const undo = matchesRuntimeShortcut("edit.undo", event, SHORTCUT_PLATFORM) === true;
      const redo = matchesRuntimeShortcut("edit.redo", event, SHORTCUT_PLATFORM) === true;
      if (!undo && !redo) return;
      event.preventDefault();
      if (redo) {
        if (canRedoSelection || (operationHistory?.redoTop !== null && operationHistory?.redoTop !== undefined)) {
          void redoLastOperation();
        }
      } else if (canUndoSelection || library !== null) {
        void undoLastFileOp();
      }
    };
    document.addEventListener("keydown", onUndoRedoKeyDown);
    return () => document.removeEventListener("keydown", onUndoRedoKeyDown);
  }, [busy, canRedoSelection, canUndoSelection, editableTextFocused, library, operationHistory, undoLastFileOp, redoLastOperation]);

  // Mouse chords cannot be registered as Electron accelerators. Route them
  // through the renderer while keeping native menus authoritative for keys.
  useEffect(() => listenForMouseShortcutInputs(document, (input, event) => {
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable) ||
      hasActiveModalDialog()
    ) return;
    if (matchesRuntimeShortcut("window.toggle-fullscreen", input, SHORTCUT_PLATFORM) === true) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void shellApi?.windowControl("fullscreen-toggle");
      return;
    }
    if (busy) return;
    const undo = matchesRuntimeShortcut("edit.undo", input, SHORTCUT_PLATFORM) === true;
    const redo = matchesRuntimeShortcut("edit.redo", input, SHORTCUT_PLATFORM) === true;
    if (!undo && !redo) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (redo) {
      if (canRedoSelection || (operationHistory?.redoTop !== null && operationHistory?.redoTop !== undefined)) {
        void redoLastOperation();
      }
    } else if (canUndoSelection || (operationHistory?.undoTop !== null && operationHistory?.undoTop !== undefined)) {
      void undoLastFileOp();
    }
  }), [
    busy,
    canRedoSelection,
    canUndoSelection,
    operationHistory,
    redoLastOperation,
    shellApi,
    undoLastFileOp,
  ]);

  // Serpent-f74e48: during a text search the ordinary folder-card-row is
  // reused directly (matching folders appear as the same cards as browsing)
  // instead of a bespoke "search results" section. The row is hoisted so it
  // also renders when the asset grid resolves to the empty state (search can
  // match folders while zero assets match). Folder results are FolderBrowseEntry
  // and therefore render through the exact same FolderCard as the browser.
  const searchActive = searchValue.trim() !== "";
  const folderRowEntries =
    !showTrash && searchActive && searchFolderResults.length > 0
      ? filteredFolderBrowseEntries(
          searchFolderRealKey === searchFolderMatchKey && searchFolderRealEntries.length > 0
            ? searchFolderRealEntries
            : searchFolderResults,
          filteredFolderCounts,
        )
      : canvasFolderBrowseEntries;
  const folderCardRowVisible =
    library !== null && folderRowEntries.length > 0;
  const folderCardRowElement = folderCardRowVisible ? (
    <div
      className={
        browseCanvasBodyLayout.mode === "folders-only"
          ? "folder-card-row is-folders-only"
          : "folder-card-row"
      }
      style={
        {
          "--folder-card-size": `${folderCardWidthPx}px`,
          ...(panelResizing && panelReflowFrozenWidthRef.current
            ? {
                width: `${panelReflowFrozenWidthRef.current}px`,
              }
            : {}),
        } as CSSProperties
      }
    >
      {folderRowEntries.map((entry) => (
        <FolderCard
          cut={assetCutState.cutFolderIds.has(entry.folderId)}
          draggable={!showTrash}
          entry={entry}
          rename={inlineFolderEdit?.kind === 'rename' && inlineFolderEdit.folderId === entry.folderId ? inlineFolderEdit : null}
          onRenameChange={changeInlineFolderEdit}
          onRenameCommit={() => void commitInlineFolderEdit()}
          onRenameCancel={cancelInlineFolderEdit}
          onRenameRequest={(folderId, currentName) => openInlineFolderRename(folderId, currentName)}
          key={entry.folderId}
          libraryId={library.libraryId}
          trashed={showTrash}
          filteredCount={
            showTrash || !filteredFolderCounts
              ? undefined
              : filteredFolderCounts.byFolderId.get(entry.folderId) ?? 0
          }
          {...(showTrash
            ? {}
            : createFolderCardDropHandlers(entry.folderId))}
          onDragStart={(event) => {
            const folderIds = resolveDraggedFolderIds(
              entry.folderId,
              selectedFolderIds,
            );
            // Serpent-374266: let the sidebar validate drop targets with it.
            managedFolderDragIdsRef.current = [...folderIds];
            if (!showTrash) startQuickDrag(event.dataTransfer, library?.libraryId, folderIds.map(id => ({ kind: "folder", id })));
            event.dataTransfer.setData(
              MANAGED_FOLDERS_DRAG_TYPE,
              JSON.stringify(folderIds),
            );
            event.dataTransfer.effectAllowed = "move";
          }}
          onClick={(folderId, event) => {
            if (
              !showTrash &&
              (IS_MAC_PLATFORM ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
              event.shiftKey &&
              !event.altKey
            ) {
              event.preventDefault();
              event.stopPropagation();
              openFolderInNewTab(folderId);
              return;
            }
            // During a search a folder-result click enters the folder (the
            // browse-only selection semantics do not apply in search).
            if (searchActive) {
              void chooseFolder(folderId);
              return;
            }
            handleFolderCardClick(folderId, event);
          }}
          onAuxClick={showTrash ? undefined : (folderId, event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            event.stopPropagation();
            openFolderInNewTab(folderId);
          }}
          onContextMenu={(clickedEntry, event) => {
            event.preventDefault();
            if (showTrash) {
              openContextMenu(
                {
                  type: "trashed-folder",
                  tombstoneId: clickedEntry.folderId,
                  name: clickedEntry.name,
                  relativePath: clickedEntry.relativePath,
                },
                { x: event.clientX, y: event.clientY },
              );
              return;
            }
            const intent = resolveBrowseContextMenuIntent(
              { kind: "folder", id: clickedEntry.folderId },
              {
                assetIds: selectedAssetIds,
                folderIds: selectedFolderIds,
              },
            );
            if (intent.type === "single-folder") {
              setSelectedFolderIds([intent.folderId]);
              setSelectedAssetIds([]);
              openContextMenu(
                {
                  type: "folder",
                  folderId:
                    clickedEntry.linkedFolderId ?? intent.folderId,
                  name: clickedEntry.name,
                  locationKind: clickedEntry.locationKind,
                  linkedRelativePath:
                    clickedEntry.locationKind === "linked" &&
                    clickedEntry.relativePath
                      ? clickedEntry.relativePath
                      : undefined,
                },
                { x: event.clientX, y: event.clientY },
              );
              return;
            }
            if (intent.type !== "multi") return;
            openContextMenu(
              {
                type: "multi-asset",
                assetIds: [...intent.assetIds],
                folderIds: [...intent.folderIds],
                count:
                  intent.assetIds.length + intent.folderIds.length,
              },
              { x: event.clientX, y: event.clientY },
            );
          }}
          onDoubleClick={(folderId) => {
            if (showTrash) {
              const entry = folderRowEntries.find(
                (item) => item.folderId === folderId,
              );
              if (!entry) return;
              void enterTrashAt(entry.folderId);
              return;
            }
            void chooseFolder(folderId);
          }}
          onMouseDown={(event) => {
            cardMouseDownRef.current = event.button;
          }}
          selected={selectedFolderIdSet.has(entry.folderId)}
        />
      ))}
    </div>
  ) : null;

  // Derived 3-state WebDAV sync indicator + hover summary (Item 3)
  const librarySwitcherSyncState: LibrarySwitcherSyncState = (() => {
    if (syncBindingStatus === "none") return "none";
    if (syncProgress && syncProgress.phase !== "complete") return "syncing";
    if (syncLastError) return "failed";
    return syncBindingStatus;
  })();

  const syncDisplay = formatSyncProgress(syncProgress, t);
  const librarySwitcherSyncSummary: string | null = (() => {
    if (librarySwitcherSyncState === "syncing" && syncProgress) {
      return syncDisplay
        ? t("shell.syncProgressSummary", { summary: syncDisplay.summary })
        : t("shell.syncStateSyncing");
    }
    if (librarySwitcherSyncState === "failed" && syncLastError) {
      return t("shell.syncFailedSummary", { reason: syncLastError });
    }
    return null;
  })();

  // Derived pending job count per plugin for sidebar badges (Item 12)
  const pluginPendingCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!pluginJobs) return counts;
    for (const job of pluginJobs.jobs) {
      if (job.status === "queued" || job.status === "running") {
        counts.set(job.ownerPluginId, (counts.get(job.ownerPluginId) ?? 0) + 1);
      }
    }
    return counts;
  }, [pluginJobs]);

  // Active offline linked folder when browsing in read-only mode (Item 2)
  const activeOfflineLinkedFolder = useMemo(() => {
    if (!assetScope || assetScope === "all" || assetScope === "root") return null;
    const virtual = parseLinkedVirtualFolderId(assetScope);
    const rootId = virtual ? virtual.linkedFolderId : assetScope;
    const match = linkedFolders.find((lf) => lf.folderId === rootId && lf.status === "offline");
    return match ?? null;
  }, [assetScope, linkedFolders]);

  // Active background jobs for folded native top progress bar (Item 20)
  const activeBannerJobs: BackgroundJobBannerItem[] = (() => {
    const list: BackgroundJobBannerItem[] = [];
    if (importProgress && !["complete", "cancelled", "failed"].includes(importProgress.phase)) {
      list.push({
        id: `import:${importProgress.importId}`,
        category: "import",
        title: t("jobsBanner.importTitle"),
        detail:
          importProgress.totalFiles > 0
            ? `${importProgress.filesProcessed}/${importProgress.totalFiles}`
            : undefined,
        progress:
          importProgress.totalFiles > 0
            ? importProgress.filesProcessed / importProgress.totalFiles
            : undefined,
        status: "running",
        onStop:
          importProgress.cancelable
            ? () => {
                void cancelImport("stop");
              }
            : undefined,
      });
    }
    if (
      (aiAnalyzing || (aiJobs !== null && aiJobs.queued + aiJobs.running > 0)) &&
      aiProgressBannerVisible
    ) {
      const batchProgress = aiBatchProgress;
      list.push({
        id: "ai:analyze",
        category: "ai",
        title:
          batchProgress && batchProgress.batchTotal > 0
            ? t("toast.aiAnalyzeProgressCount", {
                done: String(batchProgress.done),
                total: String(batchProgress.batchTotal),
              })
            : t("toast.aiAnalyzeStarted"),
        progress:
          batchProgress && batchProgress.batchTotal > 0
            ? batchProgress.ratio ?? 0
            : undefined,
        status: "running",
        onStop: () => void controlAiJobs("cancel"),
      });
    }
    if (syncProgress && syncProgress.phase !== "complete") {
      list.push({
        id: "sync:webdav",
        category: "sync",
        title: t("shell.syncStateSyncing"),
        detail: syncDisplay?.summary,
        progress: syncDisplay?.ratio,
        status: "running",
      });
    }
    if (pluginJobActivity !== null) {
      const pluginProgressMessage = formatPluginJobProgressMessage(pluginJobActivity);
      list.push({
        id: `plugin:${pluginJobActivity.jobId}`,
        category: "plugin",
        title: formatPluginJobPluginName(pluginJobActivity.ownerPluginId),
        detail: pluginProgressMessage || undefined,
        progress:
          pluginJobActivity.status === "interrupted"
            ? undefined
            : getPluginJobDisplayProgress(pluginJobActivity),
        status:
          pluginJobActivity.status === "failed"
            ? "failed"
            : pluginJobActivity.status === "succeeded"
              ? "succeeded"
              : pluginJobActivity.status === "interrupted"
                ? "interrupted"
                : "running",
      });
    }
    return list;
  })();

  // Auto-uncollapse the top jobs banner whenever all jobs finish so the next
  // batch of background jobs starts visible again.
  useEffect(() => {
    if (activeBannerJobs.length > 0 || !jobsBannerCollapsed) return;
    const timer = setTimeout(() => setJobsBannerCollapsed(false), 0);
    return () => clearTimeout(timer);
  }, [activeBannerJobs.length, jobsBannerCollapsed]);

  return (
    <>
    <HoverTipHost />
    <PluginUiDialogHost onOpenChange={setPluginUiDialogOpen} pluginApi={pluginManagerApi} />
    <PluginCrashAttributionHost libraryId={library?.libraryId} pluginApi={pluginManagerApi} />
    <EditTextContextMenuHost />
    {libraryLoading && libraryLoadingVisible && !blockingImportOverlayVisible && !blockingDeleteOverlayVisible ? (
      <LibraryLoadingOverlay
        name={libraryLoading.name}
        operation={libraryLoading.operation}
        onCancel={
          libraryLoading.operation === "deleting"
            ? undefined
            : () => {
                void api?.cancelOpen().then((result) => {
                  if (!result.ok) return;
                  setLibraryLoading(null);
                  setUiState("idle");
                  setDialog(null);
                  setImportLibraryChooserOpen(false);
                  setOpenLibraryChooserOpen(true);
                });
              }
        }
      />
    ) : null}
    {blockingImportOverlayVisible ? (
      <ImportProgressOverlay
        actionsDisabled={importInterrupt !== null}
        onCancel={() => {
          void cancelImport("abandon");
        }}
        onStop={() => {
          void cancelImport("stop");
        }}
        onDismiss={dismissImportOverlay}
        progress={importProgress}
        transferKind={libraryTransferKind}
        transferName={libraryTransferName}
      />
    ) : null}
    {/* Import decision dialogs must sit outside .app-shell (isolation:isolate)
        and after the progress overlay so they remain clickable (Serpent-224ac8). */}
    <ImageSequenceImportDialog
      error={imageSequenceImportError}
      offer={imageSequenceImportOffer}
      sequenceIndex={imageSequenceImportIndex}
      previewSource={imageSequencePreviewSource}
      purpose={imageSequenceConfirmPurpose}
      onCancel={() => {
        postImportSequencePlanRef.current = null;
        setImageSequenceImportOffer(null);
        setImageSequenceImportError(null);
        if (imageSequenceConfirmPurpose === "import") {
          setImportProgress(null);
        }
      }}
      onConfirm={(input) => void confirmImageSequenceImportOffer(input)}
      open={imageSequenceImportOffer !== null}
      submitting={imageSequenceImportSubmitting}
    />
    {conflicts && conflictPhase === "name" && library && (
      <NameConflictDialog
        conflicts={conflicts}
        libraryId={library.libraryId}
        decision={nameDecision}
        remember={rememberNameConflict}
        onDecisionChange={setNameDecision}
        onRememberChange={setRememberNameConflict}
        onCancel={() => void abandonConflicts()}
        onConfirm={() => confirmNameConflictDialog()}
        submitting={importDecisionSubmitting}
      />
    )}
    {conflicts && conflictPhase === "duplicate" && library && (
      <ContentDuplicateDialog
        conflicts={conflicts}
        libraryId={library.libraryId}
        decision={duplicateDecision}
        remember={rememberDuplicate}
        onDecisionChange={setDuplicateDecision}
        onRememberChange={setRememberDuplicate}
        onCancel={() => void abandonConflicts()}
        onConfirm={() => confirmContentDuplicateDialog()}
        submitting={importDecisionSubmitting}
      />
    )}
    <ImportSourceFailureDialog
      key={importSourceFailurePlan?.importId ?? "import-source-failure"}
      onCancel={() => void abandonSourceFailure()}
      onConfirm={(input) => void skipImportSourceFailureWith(input)}
      open={importSourceFailurePlan !== null}
      plan={importSourceFailurePlan}
      submitting={importDecisionSubmitting}
    />
    {importSpacePlan ? (
      <ImportSpaceDialog
        cancelLabel={t("common.cancel")}
        description={t("dialog.importSpace.summary", {
          available: formatBytes(importSpacePlan.availableBytes),
          count: importSpacePlan.importFirstCount,
          files: importSpacePlan.totalFiles,
          required: formatBytes(importSpacePlan.requiredBytes),
        })}
        importFirstCount={importSpacePlan.importFirstCount}
        importFirstLabel={t("dialog.importSpace.importFirst", {
          count: importSpacePlan.importFirstCount,
        })}
        importingLabel={t("dialog.importSpace.importing")}
        onCancel={() => void resolveImportSpace("cancel")}
        onImportFirst={() => void resolveImportSpace("import-first-fitting")}
        open
        submitting={importSpaceSubmitting}
        title={t("dialog.importSpace.title")}
      />
    ) : null}
    {fileBatchVisible && fileBatch && fileBatch.libraryId === library?.libraryId &&
    !blockingImportOverlayVisible && !blockingDeleteOverlayVisible ? (
      <FileBatchProgressOverlay progress={fileBatch} onDismiss={() => setFileBatch(null)} />
    ) : null}
    {blockingDeleteOverlayVisible && !blockingImportOverlayVisible ? (
      <DeleteProgressOverlay
        onCancel={() => {
          void cancelDiskDelete();
        }}
        progress={deleteProgress}
      />
    ) : null}
    {exportProgress &&
    !["complete", "cancelled", "failed"].includes(exportProgress.phase) &&
    !blockingImportOverlayVisible &&
    !blockingDeleteOverlayVisible ? (
      <BlockingProgressOverlay
        cancelLabel={t("progress.cancelExport")}
        detail={
          exportProgress.phase === "snapshot-db"
            ? t("progress.snapshotDb")
            : exportProgress.phase === "enumerate"
              ? t("progress.enumerateFiles")
              : exportProgress.phase === "compress"
                ? t("progress.compressing")
                : t("progress.copyingFiles", {
                    processed: exportProgress.filesProcessed,
                    total: exportProgress.totalFiles,
                    bytesProcessed: formatBytes(exportProgress.bytesProcessed),
                    bytesTotal: formatBytes(exportProgress.totalBytes),
                  })
        }
        indeterminate={exportProgress.totalFiles <= 0}
        kind="export"
        max={exportProgress.totalFiles > 0 ? exportProgress.totalFiles : undefined}
        onCancel={exportProgress.exportId ? () => void cancelExport() : undefined}
        title={t("progress.exportingLibrary")}
        value={exportProgress.totalFiles > 0 ? exportProgress.filesProcessed : undefined}
      />
    ) : null}
    <main
      data-shortcut-version={shortcutRuntimeVersion}
      data-shell-layout={shellLayout}
      className={`app-shell${leftOpen ? "" : " left-collapsed"}${rightOpen ? "" : " right-collapsed"}${panelResizing ? " is-resizing" : ""}`}
      style={panelResizeShellStyle as React.CSSProperties}
    >
      <header className="app-toolbar">
        <div className="toolbar-cluster toolbar-nav-cluster">
          <ToolButton
            icon={leftOpen ? "panel-left-close" : "panel-left"}
            label={leftOpen ? t("shell.collapseNav") : t("shell.expandNav")}
            onClick={() => setLeftOpen((v) => !v)}
            pressed={leftOpen}
          />
          {isPrimaryWindow ? (
            <LibrarySwitcher
              busy={busy}
              disabled={!api}
              portaled
              syncStatus={librarySwitcherSyncState}
              syncSummary={librarySwitcherSyncSummary}
              importMenuCopy={importMenuCopy}
              libraryName={library?.displayName ?? null}
              libraryOpen={Boolean(library)}
              onCloseLibrary={() => void closeLibrary()}
              onRemoveLibrary={() => void removeLibrary()}
              onDeleteLibraryFromDisk={() => requestDeleteLibraryFromDisk()}
              onOpenLibrarySettings={() => {
                setAppSettingsOpen(false);
                setLibrarySettingsInitialCategory("general");
                setLibrarySettingsOpen(true);
              }}
              onCreateLibrary={() => {
                setDialogValue(t("shell.myLibrary"));
                setCreateLibraryPhase("form");
                setDialog("library");
              }}
              onExportLibrary={() => setExportDialogOpen(true)}
              onImportFolder={() => void importAssets("folder")}
              onImportLibrary={() => {
                setOpenLibraryChooserOpen(false);
                setImportLibraryChooserOpen(true);
              }}
              onImportLinkedFolder={() => void importFolderAsLinked()}
              onMenuOpen={() => void refreshRecentLibraries()}
              onOpenLibrary={() => {
                setImportLibraryChooserOpen(false);
                setOpenLibraryChooserOpen(true);
              }}
              onOpenRecent={(path) => void openRecentLibrary(path)}
              onForgetRecent={(path) => void forgetRecentLibrary(path)}
              recentLibraries={recentLibraries}
            />
          ) : null}
        </div>
        <div className="toolbar-cluster toolbar-workspace-cluster">
          <div className="toolbar-workspace-main">
            <div className="toolbar-workspace-leading">
              <ScopeHistoryButtons
                // Serpent-b7e173：预览已是历史条目（打开查看器必压在某浏览 scope 上），
                // 所以后退/前进由纯历史驱动即可，无需对预览做任何特判。
                canBack={navHistoryUi.canBack}
                canForward={navHistoryUi.canForward}
                onBack={() => void goWorkspaceBack()}
                onForward={() => void goWorkspaceForward()}
              />
              {IS_WINDOWS_PLATFORM ? (
                <MainMenu disabled={busy} sections={mainMenuSections} />
              ) : isPrimaryWindow ? (
                <AppSettingsEntry
                  disabled={busy}
                  onOpen={() => {
                    if (!isPrimaryWindowRef.current) return;
                    setAppSettingsCategory("general");
                    setAppSettingsOpen(true);
                  }}
                />
              ) : null}
            </div>
            <WorkspaceTabs
              activeTabId={workspaceTabsState.activeTabId}
              disabled={!library || busy}
              tabs={workspaceTabPresentations}
              incomingDragHover={incomingTabDragHover}
              dropIndexResolverRef={dropIndexResolverRef}
              onCrossWindowDragUpdate={handleCrossWindowTabDragUpdate}
              onCrossWindowDragCancel={handleCrossWindowTabDragCancel}
              onCrossWindowDrop={(drop) => void handleCrossWindowTabDrop(drop)}
              canTearOff={windowCount > 1 || workspaceTabPresentations.length > 1}
              useNativeDragPreview={
                Boolean(shellApi?.updateCrossWindowTabDrag) &&
                !(typeof window !== "undefined" && "__SERPENT_E2E_LOCALE__" in window)
              }
              onAdd={() => {
                void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
                  if (ok) void addWorkspaceTab();
                });
              }}
              onClose={(tabId) => {
                const dirtyFilter = getDirtyFilterForClosingTab(tabId);
                void (dirtyFilter
                  ? confirmLeaveDirtyPluginView(dirtyFilter)
                  : Promise.resolve(true)
                ).then((ok) => {
                  if (ok) void closeWorkspaceTab(tabId);
                });
              }}
              onSelect={(tabId) => {
                if (tabId === workspaceTabsState.activeTabId) return;
                void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
                  if (ok) void selectWorkspaceTab(tabId);
                });
              }}
              onReorder={(tabId, toIndex) => moveWorkspaceTab(tabId, toIndex)}
              onContextMenu={(tabId, position) => {
                const tab = workspaceTabPresentations.find(
                  (candidate) => candidate.id === tabId,
                );
                if (!tab) return;
                openContextMenu(
                  {
                    type: "workspace-tab",
                    tabId,
                    name: tab.title,
                    entity: tab.entity,
                    canClose: workspaceTabPresentations.length > 1,
                    canCloseOthers: workspaceTabPresentations.length > 1,
                  },
                  position,
                );
              }}
            />
            <div
              aria-hidden="true"
              className="workspace-tabs-window-grip"
              data-testid="workspace-tabs-window-grip"
            />
          </div>
          <form
            className="toolbar-workspace-search"
            onSubmit={(event) => void runSearch(event)}
            role="search"
          >
            <div
              className={`search-control-wrap${searchValue.trim() ? " has-value" : ""}${semanticSearchActive ? " is-semantic" : ""}`}
            >
              <Icon name="search" size={15} />
              <input
                aria-activedescendant={
                  searchHistoryOpen && searchHistoryActiveIndex >= 0
                    ? `search-history-${searchHistoryActiveIndex}`
                    : undefined
                }
                aria-autocomplete="list"
                aria-controls={searchHistoryOpen ? "search-history-list" : undefined}
                aria-expanded={
                  searchHistoryOpen &&
                  filterSearchHistory(searchHistory, searchValue).length > 0
                }
                aria-label={t("toolbar.searchLibrary")}
                className="search-control"
                disabled={!library}
                onBlur={() => {
                  setSearchHistoryOpen(false);
                  setSearchHistoryActiveIndex(-1);
                }}
                onChange={(event) => {
                  searchHistoryDismissedUntilInputRef.current = false;
                  setSearchValue(event.target.value);
                  setSearchHistoryActiveIndex(-1);
                  setSearchHistoryOpen(true);
                }}
                onFocus={() => {
                  if (searchHistoryDismissedUntilInputRef.current) return;
                  setSearchHistoryActiveIndex(-1);
                  setSearchHistoryOpen(true);
                }}
                onKeyDown={(event) => {
                  if (isImeKeyboardEvent(event)) return;
                  const matches = filterSearchHistory(searchHistory, searchValue);
                  const visibleCount = Math.min(
                    matches.length,
                    readVisibleSearchHistoryCount() ?? matches.length,
                  );
                  if (!searchHistoryOpen || visibleCount === 0) return;
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    setSearchHistoryActiveIndex(-1);
                    return;
                  }
                  const direction = searchHistoryNavigationDirection(event.key);
                  if (direction) {
                    event.preventDefault();
                    setSearchHistoryActiveIndex((current) =>
                      moveSearchHistoryIndex(current, visibleCount, direction),
                    );
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearchHistoryOpen(false);
                    setSearchHistoryActiveIndex(-1);
                    return;
                  }
                  if (event.key === "Enter" && searchHistoryActiveIndex >= 0) {
                    const query = matches[searchHistoryActiveIndex];
                    if (!query) return;
                    event.preventDefault();
                    setSearchValue(query);
                    setSearchHistoryOpen(false);
                    setSearchHistoryActiveIndex(-1);
                  }
                }}
                placeholder={t("toolbar.searchPlaceholder")}
                ref={searchInputRef}
                role="combobox"
                type="search"
                value={searchValue}
              />
              {searchHistoryOpen && library && (
                <SearchHistoryPopover
                  activeIndex={searchHistoryActiveIndex}
                  items={filterSearchHistory(searchHistory, searchValue)}
                  onClear={() => {
                    clearSearchHistory(window.localStorage, library.libraryId);
                    publishSearchHistory([]);
                    setSearchHistoryActiveIndex(-1);
                    setSearchHistoryOpen(false);
                  }}
                  onHighlight={setSearchHistoryActiveIndex}
                  onPick={(query) => {
                    setSearchValue(query);
                    setSearchHistoryOpen(false);
                    setSearchHistoryActiveIndex(-1);
                    publishSearchHistory(
                      rememberSearchQuery(window.localStorage, library.libraryId, query),
                    );
                  }}
                />
              )}
              <button
                aria-disabled={!library || !embeddingSearchReady}
                aria-label={t("toolbar.semanticSearch")}
                aria-pressed={semanticSearchActive}
                className={`search-semantic-toggle${semanticSearchActive ? " is-active" : ""}`}
                data-hover-tip={
                  !embeddingSearchReady
                    ? t("toolbar.semanticSearchNeedsSetup")
                    : embeddingIndex.phase === "starting" || embeddingIndex.phase === "indexing"
                      ? t("toolbar.semanticSearchIndexing")
                      : t(
                        embeddingService
                          ? "toolbar.semanticSearchHintText"
                          : "toolbar.semanticSearchHint",
                      )
                }
                disabled={!library}
                onClick={() => {
                  if (!embeddingSearchReady) return;
                  const current = loadSemanticSearchPreferences();
                  const active = current.searchMode === "semantic";
                  saveSemanticSearchPreferences({
                    version: 1,
                    enabled: current.enabled,
                    modelId: current.modelId,
                    searchMode: active ? "keyword" : "semantic",
                    pageSize: current.pageSize,
                  });
                  if (searchValue.trim()) void runSearch();
                }}
                type="button"
              >
                <Icon name="smart" size={13} />
              </button>
              <button
                aria-label={t("toolbar.searchSyntax")}
                className="search-syntax-help"
                data-hover-tip={t("toolbar.searchSyntaxHint")}
                data-hover-tip-variant="search-syntax"
                type="button"
              >
                ?
              </button>
              {searchValue.trim() !== "" && (
                <button
                  aria-label={t("toolbar.clearSearch")}
                  className="search-clear-btn"
                  disabled={!library}
                  onClick={() => setSearchValue("")}
                  type="button"
                >
                  <Icon name="close" size={12} />
                </button>
              )}
              {searchValue.trim() !== "" && (() => {
                const result = parseSearchExpressionDetailed(searchValue);
                return result.ok ? null : (
                  <span className="search-expression-error" role="alert">
                    {t("toolbar.searchExpressionError", { position: result.diagnostic.start + 1, reason: t(`toolbar.searchExpressionReasons.${searchExpressionReasonKey(result.diagnostic.code)}`) })}
                  </span>
                );
              })()}
            </div>
          </form>
        </div>
        <div className="toolbar-cluster toolbar-inspector-cluster">
          <ToolButton
            icon={rightOpen ? "panel-right-close" : "panel-right"}
            label={
              rightOpen
                ? t("shell.collapseInspector")
                : t("shell.expandInspector")
            }
            onClick={() => setRightOpen((v) => !v)}
            pressed={rightOpen}
          />
          <ToolButton
            className="tool-button window-pin-toggle"
            icon="pin"
            label={
              windowAlwaysOnTop ? t("shell.unpinWindow") : t("shell.pinWindow")
            }
            onClick={() => void toggleWindowAlwaysOnTop()}
            pressed={windowAlwaysOnTop}
          />
        </div>
        {IS_WINDOWS_PLATFORM ? (
          <>
            <WindowsWindowControls shell={shellApi} />
            <WindowEdgeResizeHandles shell={shellApi} />
          </>
        ) : null}
      </header>
      <NavigationSidebarBoundary
        tags={tags}
        tagDrag={library ? tagDrag : undefined}
        exactTag={id => !!library && isFolderRecursiveEnabled(folderRecursivePrefs, library.libraryId, "exact-tag:" + id)}
        onBrowseTag={id => void confirmLeaveDirtyPluginView().then(ok => { if (ok) void chooseTag(id); })}
        onTagNewTab={id => void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then(ok => {
          if (ok) void addWorkspaceTab({ kind: "tag", tagId: id });
        })}
        onTagNewWindow={openTagInNewWindow}
        onRenameSidebarTag={handleRenameTagInManagement}
        onDeleteSidebarTag={async id => {
          const deleted = await handleDeleteTagsInManagement([id]);
          if (deleted && activeTagId && !resolveTagScope(tags.filter(tag => tag.tagId !== id), activeTagId)) await chooseFolder("all");
          return deleted;
        }}
        onCreateTag={handleCreateTagInManagement}
        cutFolderIds={assetCutState.cutFolderIds}
        library={library}
        assetScope={assetScope}
        showTrash={showTrash}
        showTagManagement={showTagManagement}
        activePluginSidebarViewId={activePluginSidebarViewId}
        pluginSidebarViews={pluginSidebarViews}
        activeTagId={activeTagId}
        activeCollectionId={activeCollectionId}
        activeSmartCollectionId={activeSmartCollectionId}
        showIgnoredItems={showIgnoredItems}
        showMissingLinkedFiles={showMissingLinkedFiles}
        revealTarget={workspaceTabRevealTarget}
        onToggleShowIgnoredItems={() => {
          const next = !showIgnoredItems;
          setShowIgnoredItems(next);
          if (library) {
            void loadContent(library, assetScope, {
              trashMode: showTrash,
              discovery: currentQueryDefinition(),
              showIgnored: next,
            });
          }
        }}
        allAssetCount={allAssetCount}
        rootAssetCount={rootAssetCount}
        filteredFolderCounts={showTrash ? null : filteredFolderCounts}
        trashedAssetCount={trashedAssetCount}
        folders={folders}
        collections={collections}
        collectionTree={collectionTree}
        smartCollections={smartCollections}
        linkedFolders={linkedFolders}
        showCollectionInput={showCollectionInput}
        collectionInputValue={collectionInputValue}
        newCollectionParentId={newCollectionParentId}
        inlineCollectionRename={inlineCollectionRename}
        draggedCollectionId={draggedCollectionId}
        onSetDraggedCollectionId={setDraggedCollectionId}
        onChooseAllAssets={() => {
          void confirmLeaveDirtyPluginView().then((ok) => {
            if (ok) void chooseFolder("all");
          });
        }}
        onEnterTrash={() => {
          void confirmLeaveDirtyPluginView().then((ok) => {
            if (ok) void enterTrash();
          });
        }}
        onTrashContextMenu={(event) => {
          openContextMenu(
            { type: "trash" },
            { x: event.clientX, y: event.clientY },
          );
        }}
        onEnterTagManagement={() => {
          void confirmLeaveDirtyPluginView().then((ok) => {
            if (ok) void enterTagManagement();
          });
        }}
        onChoosePluginSidebarView={(viewId) => {
          if (showPluginSidebarView && activePluginSidebarViewId === viewId && !previewAsset) {
            return;
          }
          void confirmLeaveDirtyPluginView().then((ok) => {
            if (ok) void enterPluginSidebarView(viewId);
          });
        }}
        onChooseFolder={(folderId) => {
          void confirmLeaveDirtyPluginView().then((ok) => {
            if (!ok) return;
            // 普通点击 = 进入该文件夹：选区回到「只隐式选中当前文件夹」的状态。
            setSelectedFolderIds([]);
            void chooseFolder(folderId);
          });
        }}
        onOpenFolderInNewTab={openFolderInNewTab}
        onOpenCollectionInNewTab={openCollectionInNewTab}
        onOpenSmartCollectionInNewTab={openSmartCollectionInNewTab}
        onOpenTagManagementInNewTab={openTagManagementInNewTab}
        onOpenTagManagementInNewWindow={openTagManagementInNewWindow}
        processAssetDragState={processAssetDragState}
        onDropActionBadgeChange={setSidebarDropActionBadge}
        onChooseCollection={(collectionId, recursive) => {
          void confirmLeaveDirtyPluginView().then((ok) => {
            if (ok) void chooseCollection(collectionId, recursive);
          });
        }}
        onChooseSmartCollection={(collectionId) => {
          void confirmLeaveDirtyPluginView().then((ok) => {
            if (ok) void chooseSmartCollection(collectionId);
          });
        }}
        onExternalDragOver={handleTargetExternalDragOver}
        onExternalDrop={(event, targetFolderId, targetCollectionId) =>
          handleTargetExternalDrop(event, targetFolderId, targetCollectionId)
        }
        getManagedAssetDragIds={getManagedAssetDragIds}
        getManagedFolderDragIds={getManagedFolderDragIds}
        folderTreeActionsRef={folderTreeActionsRef}
        onOpenRootFolderContextMenu={({ x, y }) =>
          // Serpent-a6c516: the folder panel's blank area and the 「资源库根目录」
          // row are both the library root, so they share this menu.
          openContextMenu(
            {
              type: "folder",
              folderId: LIBRARY_ROOT_FOLDER_ID,
              // Shown in the menu's leading line and its accessible name.
              name: t("menu.libraryRoot"),
              locationKind: "managed",
              isLibraryRoot: true,
            },
            { x, y },
          )
        }
        onResolveManagedAssetDrop={resolveManagedAssetDrop}
        isInternalAssetDrag={isInternalAssetDrag}
        onAssetsDroppedOnFolder={(folderId, assetIds, mode) =>
          handleAssetsDroppedOnFolder(folderId, assetIds, mode)
        }
        onFoldersDroppedOnFolder={handleFoldersDroppedOnFolder}
        selectedFolderIds={selectedFolderIds}
        onSelectFolderRange={setSelectedFolderIds}
        onToggleFolderSelection={(folderId) => {
          // Serpent-d7acfa：侧栏 Ctrl/⌘+点击切换多选，与画布文件夹卡片共用状态。
          // 正在浏览的文件夹是「隐式选中」的：第一次 Ctrl+点击应得到 {当前, 点击}。
          const openFolderId =
            assetScope === "all" || assetScope === "root" ? null : assetScope;
          const isSelectableFolder = (candidate: string) =>
            folders.some((folder) => folder.folderId === candidate) ||
            linkedFolders.some((folder) => folder.linkedFolderId === candidate);
          setSelectedFolderIds((current) =>
            toggleFolderMultiSelection(current, folderId, {
              openFolderId,
              isSelectable: isSelectableFolder,
            }),
          );
        }}
        onAssetsDroppedOnTrash={(assetIds) =>
          handleAssetsDroppedOnTrash(assetIds)
        }
        onFoldersDroppedOnTrash={handleFoldersDroppedOnTrash}
        onAssetsDroppedOnCollection={(collectionId, assetIds, mode) =>
          handleAssetsDroppedOnCollection(collectionId, assetIds, mode)
        }
        onManagedAssetCopyModeChange={(copyMode) => {
          setAssetDragPreviewCopyMode(dragPreviewRef.current, copyMode);
        }}
        onImportFolderAsLinked={() => void importFolderAsLinked()}
        linkedFolderHintActive={linkedFolderHintShow}
        onLinkedFolderHintHover={beginLinkedFolderHintHover}
        onLinkedFolderHintHoverEnd={endLinkedFolderHintHover}
        onRelinkFolder={(folderId) => void relinkFolder(folderId)}
        onConvertLinkedDialog={setConvertLinkedDialog}
        onAddCollection={(parentId) => {
          setShowCollectionInput(true);
          setCollectionInputValue("");
          setNewCollectionParentId(parentId);
        }}
        onSetShowCollectionInput={setShowCollectionInput}
        onSetCollectionInputValue={setCollectionInputValue}
        onSetNewCollectionParentId={setNewCollectionParentId}
        onCollectionInputCommit={() => createCollection()}
        onInlineCollectionRenameChange={(value) =>
          setInlineCollectionRename((current) =>
            current ? { ...current, value } : current,
          )
        }
        onInlineCollectionRenameCommit={() => commitInlineCollectionRename()}
        onInlineCollectionRenameCancel={cancelInlineCollectionRename}
        onAddFolder={() => {
          cancelInlineSmartCollectionEdit();
          // Serpent-b8a853: while the user has never used linked folders,
          // adding an ordinary folder pulses the 导入链接文件夹 entry.
          if (linkedFolderAddHintEligible) {
            setLinkedFolderHintActive(true);
            if (linkedFolderHintStopTimerRef.current) {
              clearTimeout(linkedFolderHintStopTimerRef.current);
            }
            linkedFolderHintStopTimerRef.current = setTimeout(() => {
              linkedFolderHintStopTimerRef.current = null;
              setLinkedFolderHintActive(false);
            }, 8000);
          }
          // Serpent-186547: the folder-section 「+」 always creates at the
          // library root, independent of the folder currently in scope.
          // Subfolders are created from the folder's context menu (新建子文件夹).
          openInlineFolderCreate(null);
        }}
        onAddSmartCollection={() => {
          cancelInlineFolderEdit();
          openInlineSmartCollectionCreate();
        }}
        inlineFolderEdit={inlineFolderEdit?.kind === 'rename' && folderRowEntries.some(entry => entry.folderId === inlineFolderEdit.folderId) ? null : inlineFolderEdit}
        onInlineFolderEditChange={changeInlineFolderEdit}
        onInlineFolderEditCommit={(onCreateSuccess) =>
          void commitInlineFolderEdit((folderId, parentFolderId) => {
            onCreateSuccess?.(folderId, parentFolderId);
          })
        }
        onInlineFolderEditCancel={cancelInlineFolderEdit}
        inlineSmartCollectionEdit={inlineSmartCollectionEdit}
        onInlineSmartCollectionEditChange={changeInlineSmartCollectionEdit}
        onInlineSmartCollectionEditCommit={() =>
          void commitInlineSmartCollectionEdit()
        }
        onInlineSmartCollectionEditCancel={cancelInlineSmartCollectionEdit}
        onRenameSmartCollection={(collectionId, name) => {
          cancelInlineFolderEdit();
          openInlineSmartCollectionRename(collectionId, name);
        }}
        onBatchDeleteCollections={(ids) => void batchDeleteCollections(ids)}
        pluginPendingCounts={pluginPendingCounts}
        onOpenContextMenu={openContextMenu}
        onNestCollection={(sourceId, targetId, options) =>
          void nestCollectionUnder(sourceId, targetId, options)
        }
        onMoveCollectionToRoot={(collectionId, options) =>
          void moveCollectionToRoot(collectionId, options)
        }
        onImportDroppedFiles={(files, targetFolderId, targetCollectionId, webPayload) =>
          void importDroppedFiles(files, targetFolderId, targetCollectionId, webPayload)
        }
        onCopyManagedToLinked={(folder, assetIds) =>
          void copyManagedSelectionToLinked(folder, assetIds)
        }
        onManagedFolderDroppedOnLinked={requestManagedFolderMoveToLinked}
      />
      <section className="workspace">
        {!showPluginSidebarView && (
        <div
          className={`workspace-toolstrip${previewAsset ? " is-viewing" : previewRestoring ? " is-restoring" : ""}`}
          data-chrome="unified"
        >
        <div
          className={`workspace-bar${previewAsset ? " is-viewing" : previewRestoring ? " is-restoring" : ""}`}
        >
          <div className="workspace-title">
            {library && tagBranch && !showTrash && !showTagManagement && !showPluginSidebarView && (
              <button className="workspace-include-subfolders" type="button"
                aria-pressed={activeTagId !== tagBranch.tagId}
                {...iconActionAttrs(t("tagMgmt.recursive"))}
                onClick={() => {
                  const exact = activeTagId !== tagBranch.tagId;
                  const prefs = withFolderRecursiveEnabled(folderRecursivePrefs, library.libraryId, "exact-tag:" + tagBranch.tagId, exact);
                  setFolderRecursivePrefs(prefs);
                  saveFolderRecursivePreferences(prefs);
                  void chooseTag(exact ? tagBranch.tagId : tagBranchKey(tagBranch.name));
                }}>
                <Icon name="folders" size={14} />
              </button>
            )}
            {library &&
              !showTrash &&
              !showTagManagement &&
              !showPluginSidebarView &&
              !activeTagId &&
              !activeCollectionId &&
              !activeSmartCollectionId &&
              assetScope !== "all" &&
              assetScope !== "root" && (
                <button
                  aria-pressed={folderRecursive}
                  className={`workspace-include-subfolders${
                    recursiveHintActive ? " is-feature-hinting" : ""
                  }`}
                  onMouseEnter={() => {
                    // Hovering the highlighted affordance >0.5s dismisses the
                    // hint permanently (shared all-highlights rule).
                    includeSubfoldersHoverTimerRef.current = setTimeout(() => {
                      includeSubfoldersHoverTimerRef.current = null;
                      if (recursiveHintKey) {
                        const hinted = withFeatureHintShown(
                          featureHintPrefs,
                          recursiveHintKey,
                        );
                        setFeatureHintPrefs(hinted);
                        saveFeatureHintPreferences(hinted);
                      }
                    }, 500);
                  }}
                  onMouseLeave={() => {
                    if (includeSubfoldersHoverTimerRef.current) {
                      clearTimeout(includeSubfoldersHoverTimerRef.current);
                      includeSubfoldersHoverTimerRef.current = null;
                    }
                  }}
                  onClick={() => {
                    // Include-subfolders changes the browse result set (REQ-VIEW-004).
                    void closeAssetPreview(false);
                    const next = !folderRecursiveRef.current;
                    folderRecursiveRef.current = next;
                    setFolderRecursive(next);
                    const nextPrefs = withFolderRecursiveEnabled(
                      folderRecursivePrefs,
                      library.libraryId,
                      assetScope,
                      next,
                    );
                    setFolderRecursivePrefs(nextPrefs);
                    saveFolderRecursivePreferences(nextPrefs);
                    // Once the user has expanded this folder's children, the
                    // hint is moot and must never pulse again (Serpent-b8a853).
                    if (next && recursiveHintKey) {
                      const hintedPrefs = withFeatureHintShown(
                        featureHintPrefs,
                        recursiveHintKey,
                      );
                      setFeatureHintPrefs(hintedPrefs);
                      saveFeatureHintPreferences(hintedPrefs);
                    }
                    const searchActive = currentQueryDefinition().search !== undefined;
                    void loadContent(library, assetScope, {
                      discovery: currentQueryDefinition(),
                      // Text search is recursive by definition (REQ-FILTER-012),
                      // so changing the browse-only switch must not narrow a
                      // live search result set.
                      searchScope: searchActive
                        ? folderSearchScope(assetScope)
                        : {
                            kind: "folder",
                            folderId: assetScope,
                            recursive: next,
                          },
                    }).catch((caught) => {
                      setError(
                        toMessage(caught, t("toast.readAssetsFailed"), locale),
                      );
                    });
                  }}
                  type="button"
                  {...iconActionAttrs(t("nav.includeChildFolders"))}
                >
                  <Icon name="folders" size={14} />
                </button>
              )}
            {library &&
              !showTrash &&
              !showTagManagement &&
              !activeTagId &&
              activeCollectionId &&
              !activeSmartCollectionId && (
                <button
                  aria-pressed={collectionRecursive}
                  className="workspace-include-subfolders"
                  onClick={() => {
                    // Collection scope uses the same explicit recursive toggle
                    // as folder scope, but the control lives beside its title.
                    void closeAssetPreview(false);
                    const next = !collectionRecursiveRef.current;
                    collectionRecursiveRef.current = next;
                    setCollectionRecursive(next);
                    void chooseCollection(activeCollectionId, next);
                  }}
                  type="button"
                  {...iconActionAttrs(t("nav.includeChildCollections"))}
                >
                  <Icon name="folders" size={14} />
                </button>
              )}
            {showTagManagement || showPluginSidebarView ? (
              <span>{workspaceTitle()}</span>
            ) : (
              <ScopeBreadcrumbs
                onNavigateFolder={(folderId) => void chooseFolder(folderId)}
                onNavigateTrashTombstone={(tombstoneId) => {
                  void enterTrashAt(tombstoneId);
                }}
                segments={scopeBreadcrumbSegments}
              />
            )}
            <span className="item-count">
              {library
                ? showTagManagement
                  ? t("common.itemCount", { count: tags.length })
                  : t("common.itemCount", { count: workspaceBrowseCount })
                : t("common.notLoaded")}
            </span>
          </div>
          <div className="workspace-tools">
            {library && showTrash ? (
              <>
                <button
                  className="compact-action"
                  disabled={busy}
                  onClick={() => void emptyTrash()}
                  type="button"
                >
                  <Icon name="trash" size={14} />
                  {t("toolbar.emptyTrash")}
                </button>
                <span className="tool-separator" />
              </>
            ) : (
              library &&
              !showTrash &&
              !showTagManagement &&
              !showPluginSidebarView &&
              visibleAssets.some(
                (a) => a.availability === "missing" && !a.deletedAt,
              ) && (
                <>
                  <button
                    className="compact-action"
                    disabled={busy}
                    onClick={() => void startBatchRelink()}
                    type="button"
                  >
                    <Icon name="folder" size={14} />
                    {t("toolbar.batchRelink")}
                  </button>
                  <span className="tool-separator" />
                </>
              )
            )}
            {!showTagManagement && !showPluginSidebarView && (
              <CanvasToolbarControls
                actions={{
                  refresh: () => {
                    void refreshAssets();
                  },
                  setViewMode: (mode) => {
                    setCanvasPrefs((p) => ({ ...p, viewMode: mode }));
                  },
                  toggleField: (field) => {
                    setCanvasPrefs((p) => ({
                      ...p,
                      fields: { ...p.fields, [field]: !p.fields[field] },
                    }));
                  },
                  cycleCaptionAlign: () => {
                    setCanvasPrefs((p) => ({
                      ...p,
                      captionAlign: nextCanvasCaptionAlign(p.captionAlign),
                    }));
                  },
                  openAiSettings: () => {
                    if (!isPrimaryWindowRef.current) return;
                    setAppSettingsCategory("ai");
                    setAppSettingsOpen(true);
                  },
                  openAppSettings: () => {
                    if (!isPrimaryWindowRef.current) return;
                    setAppSettingsCategory("general");
                    setAppSettingsOpen(true);
                  },
                }}
                busy={busy}
                canvasPrefs={canvasPrefs}
                cardSize={assetViewMode === "masonry" ? masonryStopForSize(assetCardSize, cardSizeStops) : assetCardSize}
                cardSizeStops={cardSizeStops}
                libraryOpen={Boolean(library)}
                locale={locale}
                onCardSizeChange={resizeAssetCards}
                platform={SHORTCUT_PLATFORM}
              />
            )}
            <PluginToolbarButtons
              disabled={busy || library === null || showTagManagement || showPluginSidebarView}
              libraryId={library?.libraryId}
              pluginApi={(window as RendererWindow).serpent?.plugins}
              refreshKey={pluginContributionRefreshKey}
              selectedAssetIds={selectedAssetIds}
              selectedAssets={selectedAssets}
              context={pluginSurfaceContext}
            />
            <span className="tool-separator" />
            <WorkspaceToolsOverflow
              items={[
                {
                  active: backgroundJobsActive,
                  disabled: library === null,
                  id: "background-jobs",
                  label: t("toolbar.backgroundJobs"),
                  onSelect: openMediaJobs,
                },
                {
                  disabled: library === null,
                  id: "add-online-link",
                  label: t("online.addLinkAction"),
                  onSelect: () => openOnlineLinkDialog(),
                },
                {
                  id: "script-sandbox-preview",
                  label: t("automation.preview.open"),
                  onSelect: () => setScriptSandboxPreviewOpen(true),
                },
              ]}
            />
          </div>
        </div>
        <PluginWorkspaceViews
          disabled={busy || library === null || showTagManagement || showPluginSidebarView}
          libraryId={library?.libraryId}
          pluginApi={(window as RendererWindow).serpent?.plugins}
          refreshKey={pluginContributionRefreshKey}
        />
        {!showTagManagement && !showPluginSidebarView && (
        <div
          className={`workspace-discovery${previewAsset ? " is-viewing" : previewRestoring ? " is-restoring" : ""}`}
        >
          <DimensionFilterBar
            availabilityFilter={availabilityFilter}
            aspectRatioRange={aspectRatioRange}
            aspectRatioRanges={aspectRatioRanges}
            colorFilter={colorFilter}
            colorFilterPrefs={colorFilterPrefs}
            colorSimilarity={colorSimilarity}
            disabled={!library}
            interactionsLocked={dialogFocusTrapActive}
            durationRange={durationRange}
            excludeAvailabilityFilter={excludeAvailabilityFilter}
            excludeColorFilter={excludeColorFilter}
            excludeFormatFilter={excludeFormatFilter}
            excludeRatingFilter={excludeRatingFilter}
            excludeTagFilter={excludeTagFilter}
            excludedTagFilter={excludedTagFilter}
            includeAiRating={includeAiRatingFilter}
            includeAiTag={includeAiTagFilter}
            favoriteFilter={favoriteFilter}
            formatFilter={formatFilter}
            pluginFormatFilters={pluginFormatFilters}
            heightRange={heightRange}
            longEdgeRange={longEdgeRange}
            dateFilter={dateFilter}
            setDateFilter={setDateFilter}
            onClearFilter={clearDiscoveryFilter}
            onTagNamesChange={(names) => {
              // Discovery tag filters overlay the current folder/collection
              // scope. Do not set activeTagId — that is "browse by tag" mode
              // (chooseTag) and would clear folder nav highlight + folder cards
              // (Serpent-w9c6 / resolveFolderBrowseParentId).
              setTagFilter(names.join(", "));
              setActiveTagId(null);
            }}
            ratingFilter={ratingFilter}
            setAspectRatioRange={setAspectRatioRange}
            setAspectRatioRanges={setAspectRatioRanges}
            setAvailabilityFilter={setAvailabilityFilter}
            setColorFilter={setColorFilter}
            setColorSimilarity={setColorSimilarity}
            onColorFilterPrefsChange={setColorFilterPrefs}
            setDurationRange={setDurationRange}
            setExcludeAvailabilityFilter={setExcludeAvailabilityFilter}
            setExcludeColorFilter={setExcludeColorFilter}
            setExcludeFormatFilter={setExcludeFormatFilter}
            setExcludeRatingFilter={setExcludeRatingFilter}
            setExcludeTagFilter={setExcludeTagFilter}
            setIncludeAiRating={setIncludeAiRatingFilter}
            setIncludeAiTag={setIncludeAiTagFilter}
            setFavoriteFilter={setFavoriteFilter}
            setFormatFilter={setFormatFilter}
            setHeightRange={setHeightRange}
            setLongEdgeRange={setLongEdgeRange}
            allowRelevance={Boolean(searchValue.trim() || findSimilarSource)}
            setRatingFilter={setRatingFilter}
            setSortField={(field) => {
              setShuffleSeed(null);
              if (searchValue.trim() || findSimilarSource) {
                setSearchSortField(field);
                if (field === "relevance") {
                  setSearchSortOrder("desc");
                }
              } else if (field !== "relevance") {
                setSortField(field);
              }
            }}
            setSortOrder={(order) => {
              setShuffleSeed(null);
              if (searchValue.trim() || findSimilarSource) {
                if (searchSortField !== "relevance") {
                  setSearchSortOrder(order);
                }
              } else {
                setSortOrder(order);
              }
            }}
            setSourceUrlFilter={setSourceUrlFilter}
            setTagFilter={(value) => {
              // Explicit filter-bar edits leave the tag-management AND mode.
              setTagFilterMatch("any");
              setTagFilter(value);
              setTagFilterExpression("");
            }}
            tagFilterExpression={tagFilterExpression}
            tagFilterLastValidExpression={tagFilterLastValidExpression}
            tagFilterMode={tagFilterMode}
            setTagFilterExpression={(value) => {
              setTagFilterExpression(value);
              if (parseSearchExpressionDetailed(value, "tags").ok) setTagFilterLastValidExpression(value);
            }}
            setTagFilterMode={setTagFilterMode}
            tagFilterMatch={tagFilterMatch}
            setTagFilterMatch={setTagFilterMatch}
            setExcludedTagFilter={setExcludedTagFilter}
            setWidthRange={setWidthRange}
            shuffleActive={shuffleSeed !== null}
            onShuffle={() => {
              setShuffleSeed((prev) => {
                const next = Date.now() >>> 0;
                return prev === null ? next : (next ^ ((prev + 1) >>> 0)) >>> 0;
              });
            }}
            snapshot={{
              colorFilter,
              excludeColorFilter,
              formatFilter,
              excludeFormatFilter,
              tagFilter,
              tagFilterExpression,
              tagFilterMode,
              tagFilterLastValidExpression,
              excludeTagFilter,
              excludedTagFilter,
              includeAiTagFilter,
              ratingFilter,
              excludeRatingFilter,
              includeAiRatingFilter,
              favoriteFilter,
              sourceUrlFilter,
              availabilityFilter,
              excludeAvailabilityFilter,
              widthRange,
              heightRange,
              aspectRatioRange,
              aspectRatioRanges,
              longEdgeRange,
              durationRange,
              dateFilter,
            }}
            sortField={searchValue.trim() || findSimilarSource ? searchSortField : sortField}
            sortOrder={searchValue.trim() || findSimilarSource ? searchSortOrder : sortOrder}
            sourceUrlFilter={sourceUrlFilter}
            tagFilter={tagFilter}
            tags={tags}
            widthRange={widthRange}
          />
        </div>
        )}
        </div>
        )}
        {activeBannerJobs.length > 0 && !jobsBannerCollapsed && (
          <UnifiedJobsProgressBanner
            items={activeBannerJobs}
            onCollapse={() => {
              setJobsBannerCollapsed(true);
              setAiProgressBannerVisible(false);
              if (pluginJobActivity) hidePluginJobActivity(pluginJobActivity.jobId);
            }}
            onOpenDetails={openMediaJobs}
            onStopAll={() => {
              for (const job of activeBannerJobs) {
                job.onStop?.();
              }
            }}
          />
        )}
        {activeOfflineLinkedFolder &&
          dismissedOfflineLinkedId !== activeOfflineLinkedFolder.folderId &&
          !showTrash &&
          !showTagManagement &&
          !showPluginSidebarView &&
          !previewAsset && (
            <OfflineLinkedFolderBar
              absoluteRootPath={activeOfflineLinkedFolder.absoluteRootPath}
              folderName={activeOfflineLinkedFolder.displayName}
              onRecheck={() => {
                setRecheckingOfflineLinked(true);
                void reloadCurrentContent().finally(() => {
                  setRecheckingOfflineLinked(false);
                });
              }}
              onRelink={() => void relinkFolder(activeOfflineLinkedFolder.folderId)}
              onStayReadOnly={() =>
                setDismissedOfflineLinkedId(activeOfflineLinkedFolder.folderId)
              }
              rechecking={recheckingOfflineLinked}
            />
          )}
        <div
          aria-busy={workspaceNavigationPending || workerRecoveryState === 'recovering'}
          className={`workspace-canvas-host${previewAsset || previewRestoring ? " is-viewing" : ""}${previewRestoring ? " is-restoring" : ""}${previewRestoring && previewCanvasReady ? " is-restore-visible" : ""}${workspaceNavigationPending ? " is-navigating" : ""}`}
        >
          {renderedToastStack.length > 0 || workerRecoveryState !== 'ready'
            ? createPortal(
                <div
                  aria-atomic="false"
                  aria-live="polite"
                  className="workspace-notice-stack workspace-notice"
                >
                  {workerRecoveryState !== 'ready' ? (
                    <Notice
                      className="workspace-notice-item"
                      message={t(workerRecoveryState === 'recovering' ? 'toast.workerRecovering' : 'toast.workerFailed')}
                      tone={workerRecoveryState === 'recovering' ? 'warning' : 'error'}
                    />
                  ) : null}
                  {(() => {
                    const latestHistoryToastId = renderedToastStack.find(
                      (item) =>
                        !item.closing &&
                        item.kind === "notice" &&
                        Boolean(item.historyEntryId),
                    )?.id;
                    return renderedToastStack.map((message) => {
                    const isVisibleToast = !message.closing;
                    const canUndoImport =
                      isVisibleToast &&
                      message.kind === "notice" &&
                      Boolean(message.importUndoToken);
                    const canUndo =
                      canUndoImport ||
                      (isVisibleToast &&
                        message.kind === "notice" &&
                        (Boolean(message.onUndo) ||
                          (Boolean(message.historyEntryId) &&
                            message.id === latestHistoryToastId)));
                    return (
                      <WorkspaceNoticeBanner
                        key={message.id}
                        closing={message.closing}
                        message={message}
                        onDismiss={() => dismissToast(message.id)}
                        onTransitionEnd={handleToastTransitionEnd}
                        onUndo={
                          canUndo
                            ? () => {
                                if (message.importUndoToken) {
                                  void undoImportedAssets(message.importUndoToken);
                                } else if (message.onUndo) {
                                  dismissToast(message.id);
                                  void message.onUndo();
                                } else if (message.historyEntryId) {
                                  dismissToast(message.id);
                                  void undoLastFileOp(message.historyEntryId);
                                }
                              }
                            : undefined
                        }
                        toastId={message.id}
                        undoLabel={canUndo ? (message.undoLabel ?? t("action.undo")) : undefined}
                      />
                    );
                  });
                  })()}
                </div>,
                document.body,
              )
            : null}
        {findSimilarSource
          && findSimilarSource.libraryId === library?.libraryId
          && findSimilarSource.workspaceTabId === workspaceTabsState.activeTabId
          && !previewAsset ? (
            <FindSimilarBanner
              coverUrl={findSimilarSource.coverUrl}
              displayName={findSimilarSource.displayName}
              onBack={() => void goWorkspaceBack()}
            />
          ) : null}
        <div
          className={`workspace-canvas${previewAsset ? " is-viewing" : previewRestoring ? " is-restoring" : ""}${externalDropActive ? " is-external-drop" : ""}${canvasDropHighlight === "allowed" ? " is-cross-window-asset-drop-target" : canvasDropHighlight === "forbidden" ? " is-cross-window-asset-drop-forbidden" : ""}`}
          inert={workerRecoveryState !== 'ready'}
          onDragEnter={handleExternalDragEnter}
          onDragLeave={(event) => {
            handleCanvasDragLeave(event);
            handleExternalDragLeave(event);
          }}
          onDragOver={handleExternalDragOver}
          onDragOverCapture={(event) => {
            if (showTagManagement) return;
            handleCanvasDragOverCapture(event);
            if (!event.isPropagationStopped()) {
              handleExternalDragOver(event);
            }
          }}
          onDropCapture={showTagManagement ? undefined : handleCanvasDropCapture}
          onDrop={handleExternalDrop}
          onKeyDown={handleCanvasTypeaheadKeyDown}
          onMouseDown={handleCanvasMouseDown}
          onContextMenu={(event) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            if (
              target.closest(
                ".asset-card, .folder-card, button, [role='button'], [role='menuitem'], a, input, textarea, select",
              )
            ) {
              return;
            }
            if (!library || previewAsset || showTagManagement || showPluginSidebarView) return;
            event.preventDefault();
            const createParentId = resolveBrowseCreateFolderParentId({
              assetScope,
              showTrash,
              activeTagId,
              activeCollectionId,
              activeSmartCollectionId,
              folders,
              linkedFolders,
              searchActive: Boolean(searchValue.trim() || findSimilarSource),
              writable: library.readOnly !== true,
              interactionBlocked: busy || workspaceNavigationPending || previewRestoring,
            });
            const folderName = createParentId === null
              ? t("scope.rootFolder")
              : folders.find(folder => folder.folderId === createParentId)?.name
                ?? linkedFolders.find(folder => folder.folderId === createParentId)?.displayName;
            openContextMenu(
              {
                type: "workspace",
                ...(createParentId === undefined || folderName === undefined
                  ? {}
                  : { folder: { id: createParentId ?? LIBRARY_ROOT_FOLDER_ID, name: folderName } }),
                ...(selectedAssetIds.length > 0
                  ? { assetIds: [...selectedAssetIds] }
                  : {}),
              },
              { x: event.clientX, y: event.clientY },
            );
          }}
          ref={workspaceCanvasRef}
        >
          {/* Serpent-wgl2: rendered once, mutated directly via ref — a
              per-frame React state would re-render the whole grid. */}
          <div
            className="marquee-selection-box"
            ref={marqueeBoxRef}
          />
          {library
            ? keptSidebarViews.map((entry) => (
                <PluginSidebarViewPanel
                  activeView={entry.value}
                  hidden={!showPluginSidebarView || entry.key !== activeSidebarKeepAliveKey}
                  key={entry.key}
                  libraryId={library.libraryId}
                  pluginApi={(window as RendererWindow).serpent?.plugins}
                  state={pluginSidebarViewState}
                />
              ))
            : null}
          {library && showPluginSidebarView ? null : library && showTagManagement ? (
            <TagManagementWorkspace
              tagDrag={tagDrag}
              key={tagManagementSessionKey}
              busy={busy}
              initialViewState={tagManagementInitialState}
              onCreate={handleCreateTagInManagement}
              onDeleteMany={handleDeleteTagsInManagement}
              onMerge={handleMergeTagsInManagement}
              onOpenTag={(tagId) => void chooseTag(tagId)}
              onOpenTagInNewWindow={openTagInNewWindow}
              onRename={handleRenameTagInManagement}
              onSearchTags={(names, match) =>
                void handleSearchTagsFromManagement(names, match)
              }
              onViewStateChange={(nextState) => {
                tagManagementViewStateRef.current = nextState;
                if (navHistoryRef.current.current.kind === "tag-management") {
                  navHistoryRef.current.saveCurrentTagManagementState(nextState);
                }
              }}
              tags={tags}
            />
          ) : library ? (
            browseCanvasBodyLayout.mode !== "empty" ? (
              <>
                {folderCardRowElement}
                {browseCanvasBodyLayout.showAssetGrid && (
                  <div
                    className={`asset-grid is-${assetViewMode}`}
                    ref={assetGridRef}
                    style={{
                      ...assetGridLayoutStyle(assetViewMode, assetCardSize),
                      ...(panelResizing && panelReflowFrozenWidthRef.current
                        ? {
                            width: `${panelReflowFrozenWidthRef.current}px`,
                            maxWidth: "none",
                          }
                        : {}),
                    }}
                  >
                  {(() => {
                    const showCornerBadges =
                      shouldShowAssetCardBadges(assetCardSize);
                    const renderAssetCard = (
                      asset: AssetSummary,
                      renderOptions?: { loadImmediately?: boolean; stableSlot?: boolean },
                    ) => {
                      const typeBadge = assetTypeBadgeLabel(
                        asset.mediaType,
                        asset.displayName,
                        asset.isLivePhoto === true,
                      );
                      const showExtension =
                        showCornerBadges &&
                        canvasPrefs.fields.badgeExtension &&
                        shouldShowExtensionBadge(asset.mediaType);
                      const showDuration =
                        showCornerBadges &&
                        canvasPrefs.fields.badgeDuration &&
                        shouldShowDurationBadge(
                          asset.mediaType,
                          asset.displayName,
                          asset.durationMs,
                        );
                      const showTypeBadge =
                        showCornerBadges &&
                        canvasPrefs.fields.badgeType &&
                        Boolean(typeBadge) &&
                        shouldShowTypeBadgeAlongsideExtension(showExtension) &&
                        !asset.deletedAt &&
                        !shouldShowMissingAssetOverlay(asset.availability);
                      const sourceBadgeLabel =
                        showCornerBadges &&
                        canvasPrefs.fields.badgeSource &&
                        !showTrash &&
                        shouldShowAssetSourceBadge(
                          sourceBadgeContext,
                          asset.managedFolderId,
                        )
                          ? resolveAssetSourceBadgeLabel(
                              folders,
                              asset.managedFolderId,
                              selectedFolderId ?? null,
                            )
                          : null;
                      const trashOriginBadgeLabel =
                        showTrash &&
                        asset.deletedAt &&
                        asset.trashedFromPath
                          ? trashedFromLabel(asset.trashedFromPath, locale)
                          : null;
                      const snippetCaption = resolveSearchSnippetCaption(
                        searchSnippets.get(asset.assetId),
                        asset.displayName,
                      );
                      const syncStatus =
                        canvasPrefs.fields.badgeSync !== false
                          ? syncCardStatuses.get(asset.assetId)
                          : undefined;
                      const layoutThumbnailArtifactId =
                        layoutThumbnailArtifacts.libraryId === library?.libraryId
                          ? layoutThumbnailArtifacts.ids.get(asset.assetId)
                          : undefined;
                      const layoutEntry = virtualBrowseLayout
                        ? virtualLayoutEntryForAsset(virtualBrowseLayout, asset.assetId)
                        : undefined;
                      const cardCover = resolveAssetCardCoverUrl({
                        libraryId: library?.libraryId,
                        assetId: asset.assetId,
                        mediaType: asset.mediaType,
                        availability: asset.availability,
                        deletedAt: asset.deletedAt,
                        thumbnailStatus: layoutThumbnailArtifactId
                          ? "ready"
                          : asset.thumbnailStatus,
                        thumbnailArtifactId:
                          layoutThumbnailArtifactId ?? asset.thumbnailArtifactId,
                        layoutPreviewArtifactId:
                          layoutThumbnailArtifactId
                          ?? layoutEntry?.previewArtifactId
                          ?? null,
                        previewKind: asset.previewKind,
                        previewRevisionId: asset.previewRevisionId,
                      });
                      const showThumbnailFailure = shouldShowThumbnailFailureBadge(
                        asset,
                        thumbnailFailures.has(asset.assetId),
                      );
                      const renamingThisAsset =
                        assetRenameDialog?.assetId === asset.assetId;
                      const corruptAsset = isCorruptAsset(asset);
                      const CardTag = renamingThisAsset ? "div" : "button";
                      return (
                    <CardTag
                      aria-label={canvasPrefs.fields.name ? undefined : asset.displayName}
                      data-hover-tip={canvasPrefs.fields.name ? undefined : asset.displayName}
                      aria-pressed={selectedIdSet.has(asset.assetId)}
                      className={`asset-card${assetCutState.cutAssetIds.has(asset.assetId) ? " is-cut" : ""}${selectedIdSet.has(asset.assetId) ? " is-selected" : ""}${asset.availability === "missing" ? " is-missing" : ""}${corruptAsset ? " is-corrupt" : ""}${asset.deletedAt ? " is-trashed" : ""}${renamingThisAsset ? " is-renaming" : ""}`}
                      data-asset-id={asset.assetId}
                      data-asset-name={asset.displayName}
                      data-media-type={asset.mediaType}
                      draggable={
                        !showTrash && !renamingThisAsset && (
                          Boolean(activeCollectionId && !collectionRecursive)
                          || !nativeAssetDragEnabled
                          || (selectedIdSet.has(asset.assetId)
                            ? selectedNativeDragReady
                            : nativeDragReadyIds.has(asset.assetId))
                        )
                      }
                      key={renderOptions?.stableSlot
                        ? undefined
                        : assetCardKey(library?.libraryId, asset.assetId)}
                      {...(renamingThisAsset
                        ? { role: "group" as const }
                        : { type: "button" as const })}
                      onMouseDown={(e) => {
                        cardMouseDownRef.current = e.button;
                        if (e.button !== 0 || showTrash || renamingThisAsset || !api || !library) {
                          return;
                        }
                        const ids = resolveDraggedAssetIds(asset.assetId, selectedAssetIds);
                        api.primeAssetDrag({
                          libraryId: library.libraryId,
                          assetIds: ids,
                        });
                      }}
                      onMouseEnter={() => {
                        setHoveredAssetId(asset.assetId);
                      }}
                      onMouseLeave={() => {
                        clearHoveredAssetId(asset.assetId);
                      }}
                      onClick={(event) => {
                        if (renamingThisAsset) return;
                        handleCardClick(asset.assetId, event);
                      }}
                      onKeyDown={(event) => {
                        if (
                          renamingThisAsset ||
                          assetViewMode !== "masonry" ||
                          event.key !== "Tab"
                        ) {
                          return;
                        }
                        const nextAssetId = resolveMasonryTabTarget(
                          selectionAssetIds ?? [],
                          asset.assetId,
                          event.shiftKey,
                        );
                        if (!nextAssetId) return;
                        const nextCard = workspaceCanvasRef.current?.querySelector<HTMLElement>(
                          `.asset-card[data-asset-id="${CSS.escape(nextAssetId)}"]`,
                        );
                        if (!nextCard) return;
                        event.preventDefault();
                        nextCard.focus();
                      }}
                      onDoubleClick={() => {
                        if (renamingThisAsset) return;
                        openAssetPreview(asset);
                      }}
                      onDragEnd={() => {
                        setDraggedMemberId(null);
                        managedAssetDragIdsRef.current = null;
                        broadcastAssetDragEnd();
                        // REQ-DND-003: unmount the custom drag ghost.
                        dismissAssetDragPreview(dragPreviewRef.current);
                        dragPreviewRef.current = null;
                      }}
                      onDragOver={(event) => {
                        if (draggedMemberId) event.preventDefault();
                      }}
                      onDragStart={(event) => {
                        // Text selection can emit dragstart even when the
                        // card itself is not draggable. Never hand an editor
                        // gesture to the native file or collection drag path.
                        if (renamingThisAsset) {
                          event.preventDefault();
                          event.stopPropagation();
                          return;
                        }
                        // Collection member reorder keeps its own drag path.
                        if (activeCollectionId && !collectionRecursive) {
                          setDraggedMemberId(asset.assetId);
                          event.dataTransfer.effectAllowed = "move";
                          return;
                        }
                        // REQ-DND-001/002: folder/trash drops resolve this
                        // selection snapshot at the target (asset-drag-drop.ts).
                        const ids = resolveDraggedAssetIds(asset.assetId, selectedAssetIds);
                        const dragFacts = ids.map((dragId) => {
                          const found =
                            dragId === asset.assetId
                              ? asset
                              : visibleAssets.find((item) => item.assetId === dragId) ??
                                assets.find((item) => item.assetId === dragId);
                          return {
                            assetId: dragId,
                            locationKind: found?.locationKind ?? asset.locationKind,
                            availability: found?.availability ?? asset.availability,
                            deletedAt: found?.deletedAt ?? asset.deletedAt,
                          };
                        });
                        const dragSourceFolderId: string | null = (() => {
                          if (
                            !showTrash &&
                            !activeCollectionId &&
                            !activeSmartCollectionId &&
                            !activeTagId &&
                            assetScope !== "all"
                          ) {
                            return assetScope === "root" ? null : assetScope;
                          }
                          const uniqueFolders = new Set<string | null>();
                          for (const dragId of ids) {
                            const found =
                              dragId === asset.assetId
                                ? asset
                                : visibleAssets.find((item) => item.assetId === dragId) ??
                                  assets.find((item) => item.assetId === dragId);
                            if (!found) continue;
                            uniqueFolders.add(
                              found.locationKind === "managed"
                                ? (found.managedFolderId ?? null)
                                : (found.linkedFolderId ?? null),
                            );
                          }
                          if (uniqueFolders.size === 1) {
                            return [...uniqueFolders][0] ?? null;
                          }
                          return "__multi_source__";
                        })();
                        // Native OS drag and Chromium HTML5 drag cannot share a
                        // single session: Electron requires preventDefault()
                        // before startDrag, while in-app E2E keeps the HTML5
                        // payload to exercise internal targets. The test flag
                        // only disables the OS hand-off; production always
                        // uses the native path.
                        // `globalThis` in preload is isolated from the page
                        // world when contextIsolation is enabled. Use the
                        // explicit diagnostics bridge so E2E HTML5 drops do
                        // not enter Electron's native OS drag loop, while
                        // production still uses startDrag().
                        if (nativeAssetDragEnabled && api && library) {
                          if (!ids.every((id) => nativeDragReadyIds.has(id))) {
                            event.preventDefault();
                            api.primeAssetDrag({ libraryId: library.libraryId, assetIds: ids });
                            return;
                          }
                          // Electron's supported path is an asynchronous
                          // one-way IPC from dragstart. A synchronous round
                          // trip deadlocks when this native file drag returns
                          // to Serpent as a drop. The OS drag carries Files,
                          // so the canvas must not treat it as an import.
                          beginInternalAssetDrag();
                          broadcastAssetDragStart(dragFacts, dragSourceFolderId);
                          event.preventDefault();
                          api.startAssetDrag({
                            libraryId: library.libraryId,
                            assetIds: ids,
                          });
                          return;
                        }
                        managedAssetDragIdsRef.current = ids;
                        broadcastAssetDragStart(dragFacts, dragSourceFolderId);
                        event.dataTransfer.setData(
                          MANAGED_ASSETS_DRAG_TYPE,
                          JSON.stringify(ids),
                        );
                        // Serpent-aa3: Option/Alt during dragover selects copy
                        // vs move via dropEffect; both must be allowed here.
                        event.dataTransfer.effectAllowed = "copyMove";
                        // REQ-DND-003: replace Chromium's full-card ghost with
                        // the small, translucent, rounded preview tile
                        // (asset-drag-preview.ts); the same serpent:// URL as
                        // the card's <img>, so it is already cached.
                        const preview = showAssetDragPreview({
                          // Same URL as the card's <img>, including the
                          // original-file route for small images that
                          // have no thumbnail artifact.
                          thumbnailUrl: cardCover.url,
                          fileName: asset.displayName,
                          count: ids.length,
                          copyMode: resolveDragDropMode({
                            altKey: event.altKey,
                          }) === "copy",
                        });
                        dragPreviewRef.current = preview;
                        try {
                          event.dataTransfer.setDragImage(
                            preview,
                            ASSET_DRAG_PREVIEW_WIDTH / 2,
                            ASSET_DRAG_PREVIEW_HEIGHT / 2,
                          );
                        } catch {
                          // Synthetic DragEvent DataTransfer in headless tests may ignore setDragImage.
                        }
                      }}
                      onDrop={(event) => {
                        if (!draggedMemberId) return;
                        event.preventDefault();
                        void reorderCollectionMember(
                          draggedMemberId,
                          asset.assetId,
                        );
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        const intent = resolveBrowseContextMenuIntent(
                          { kind: "asset", id: asset.assetId },
                          {
                            assetIds: selectedAssetIds,
                            folderIds: selectedFolderIds,
                          },
                        );
                        if (intent.type === "single-asset") {
                          if (!selectedIdSet.has(intent.assetId)) {
                            recordSelectionChange(selectedAssetIds, [intent.assetId]);
                            setSelectedAssetIds([intent.assetId]);
                            setSelectedAssetId(intent.assetId);
                          }
                          setSelectedFolderIds([]);
                          if (library) {
                            openContextMenu(
                              {
                                type: "asset",
                                assetId: asset.assetId,
                                displayName: asset.displayName,
                                locationKind: asset.locationKind,
                                isAvailable: asset.availability === "available",
                                isDeleted: Boolean(asset.deletedAt),
                              },
                              { x: e.clientX, y: e.clientY },
                            );
                          }
                          return;
                        }
                        if (intent.type !== "multi" || !library) return;
                        openContextMenu(
                          {
                            type: "multi-asset",
                            assetIds: [...intent.assetIds],
                            folderIds: [...intent.folderIds],
                            count:
                              intent.assetIds.length + intent.folderIds.length,
                          },
                          { x: e.clientX, y: e.clientY },
                        );
                      }}
                      type="button"
                    >
                      {canvasTypeahead.matchedAssetId === asset.assetId ? (
                        <CanvasPrefixReadout state={canvasTypeahead} />
                      ) : null}
                      <div
                        className="asset-preview"
                        data-hover-tip={
                          showThumbnailFailure
                            ? thumbnailFailures.get(asset.assetId)
                            : undefined
                        }
                      >
                        {(() => {
                          if (asset.mediaType === "text" && api && library) {
                            return (
                              <TextAssetPreviewTile
                                api={api}
                                assetId={asset.assetId}
                                fileName={asset.relativeFilePath || asset.displayName}
                                libraryId={library.libraryId}
                                revisionId={asset.currentRevisionId}
                              />
                            );
                          }
                          const thumbCover = cardCover.url;
                          const pluginHoverNode =
                            activePluginHoverView?.assetId === asset.assetId ? (
                              <PluginCardHoverPreviewHost
                                asset={asset}
                                hoverAudioPlay={canvasPrefs.hoverAudioPlay}
                                hoverVideoSound={canvasPrefs.hoverVideoSound}
                                hovering={hoveredAssetId === asset.assetId}
                                libraryId={library?.libraryId}
                                locale={locale}
                                mediaMuted={viewerVolumeMuted}
                                mediaVolume={viewerVolume}
                                pluginApi={pluginManagerApi}
                                view={activePluginHoverView.view}
                              />
                            ) : undefined;
                          if (!pluginHoverNode && asset.spriteSheet && library) {
                            const spriteActive =
                              !asset.deletedAt &&
                              asset.availability !== "missing" &&
                              (hoveredAssetId === asset.assetId ||
                                selectedAssetId === asset.assetId);
                            const spriteUrl = sourceSrc(
                              library.libraryId,
                              asset.assetId,
                              asset.currentRevisionId,
                            );
                            if (spriteUrl || thumbCover) {
                              return (
                                <AssetCardMedia
                                  alt={asset.displayName}
                                  coverUrl={thumbCover}
                                  failed={
                                    asset.thumbnailStatus === "failed" &&
                                    !layoutThumbnailArtifactId
                                  }
                                  hovering={hoveredAssetId === asset.assetId}
                                  hoverAudioPlay={canvasPrefs.hoverAudioPlay}
                                  hoverVideoSound={canvasPrefs.hoverVideoSound}
                                  isActive={spriteActive}
                                  libraryId={library.libraryId}
                                  loadImmediately={
                                    renderOptions?.loadImmediately ??
                                    Boolean(virtualBrowseLayout)
                                  }
                                  deferUntilVisible={Boolean(virtualBrowseLayout)}
                                  mediaMuted={viewerVolumeMuted}
                                  mediaVolume={viewerVolume}
                                  preview={null}
                                  spriteSheet={asset.spriteSheet}
                                  spriteSourceUrl={spriteUrl}
                                />
                              );
                            }
                          }
                          if (!pluginHoverNode && isCardSequencePlayable(asset) && library) {
                            const sequenceActive =
                              hoveredAssetId === asset.assetId ||
                              selectedAssetId === asset.assetId;
                            if (
                              thumbCover ||
                              asset.sequence?.frames.some(
                                (frame) => frame.thumbnailArtifactId,
                              )
                            ) {
                              return (
                                <AssetCardMedia
                                  alt={asset.displayName}
                                  coverUrl={thumbCover}
                                  hovering={hoveredAssetId === asset.assetId}
                                  hoverAudioPlay={canvasPrefs.hoverAudioPlay}
                                  hoverVideoSound={canvasPrefs.hoverVideoSound}
                                  isActive={sequenceActive}
                                  libraryId={library.libraryId}
                                  loadImmediately={
                                    renderOptions?.loadImmediately
                                      ?? Boolean(virtualBrowseLayout)
                                  }
                                  deferUntilVisible={Boolean(virtualBrowseLayout)}
                                  mediaMuted={viewerVolumeMuted}
                                  mediaVolume={viewerVolume}
                                  preview={null}
                                  sequence={asset.sequence}
                                />
                              );
                            }
                          }
                          const cardActive =
                            activePreviewAssetId === asset.assetId;
                          const cardThumbFailed =
                            asset.thumbnailStatus === "failed"
                            && !layoutThumbnailArtifactId;
                          const pluginProviderEnabled = hasPluginPreviewProvider(
                            asset.assetId,
                          );
                          if (isCardHoverPreviewable(asset) || pluginProviderEnabled || pluginHoverNode !== undefined) {
                            if (
                              thumbCover ||
                              pluginHoverNode !== undefined ||
                              (cardActive && activeResolution?.url)
                            ) {
                              return (
                                <AssetCardMedia
                                  alt={asset.displayName}
                                  coverUrl={thumbCover}
                                  failed={cardThumbFailed}
                                  hovering={hoveredAssetId === asset.assetId}
                                  hoverAudioPlay={canvasPrefs.hoverAudioPlay}
                                  hoverVideoSound={canvasPrefs.hoverVideoSound}
                                  gifAutoPlay={canvasPrefs.gifAutoPlay}
                                  isActive={cardActive}
                                  libraryId={library.libraryId}
                                  loadImmediately={
                                    renderOptions?.loadImmediately
                                      ?? Boolean(virtualBrowseLayout)
                                  }
                                  deferUntilVisible={Boolean(virtualBrowseLayout)}
                                  mediaMuted={viewerVolumeMuted}
                                  mediaVolume={viewerVolume}
                                  onLiveVideoError={() =>
                                    retryLiveVideoProxyFallback(asset.assetId)
                                  }
                                  pluginHoverNode={pluginHoverNode}
                                  preview={
                                    cardActive ? activeResolution : null
                                  }
                                />
                              );
                            }
                          } else if (thumbCover) {
                            // Serpent-2ajm: unify with AssetCardMedia so a
                            // failed load shows the themed fallback icon
                            // instead of the browser's broken-image glyph.
                            return (
                              <AssetCardMedia
                                alt={asset.displayName}
                                coverUrl={thumbCover}
                                failed={cardThumbFailed}
                                hovering={hoveredAssetId === asset.assetId}
                                hoverAudioPlay={canvasPrefs.hoverAudioPlay}
                                hoverVideoSound={canvasPrefs.hoverVideoSound}
                                gifAutoPlay={canvasPrefs.gifAutoPlay}
                                isActive={false}
                                libraryId={library.libraryId}
                                loadImmediately={
                                  renderOptions?.loadImmediately
                                    ?? Boolean(virtualBrowseLayout)
                                }
                                deferUntilVisible={Boolean(virtualBrowseLayout)}
                                mediaMuted={viewerVolumeMuted}
                                mediaVolume={viewerVolume}
                                preview={null}
                              />
                            );
                          }
                          return (
                            <>
                              <Icon
                                name={
                                  cardThumbFailed ? "broken-file" : "file"
                                }
                                size={28}
                              />
                              {!showExtension &&
                                shouldShowExtensionBadge(asset.mediaType) && (
                                  <span className="asset-extension">
                                    {fileExtensionLabel(asset.displayName)}
                                  </span>
                                )}
                            </>
                          );
                        })()}
                        {sourceBadgeLabel && (
                          <span
                            aria-label={t("scope.containingFolder", {
                              name: sourceBadgeLabel,
                            })}
                            className="asset-source-badge"
                            data-hover-tip={t("scope.containingFolder", {
                              name: sourceBadgeLabel,
                            })}
                          >
                            {sourceBadgeLabel}
                          </span>
                        )}
                        {trashOriginBadgeLabel && (
                          <span
                            aria-label={t("scope.containingFolder", {
                              name: trashOriginBadgeLabel,
                            })}
                            className="asset-source-badge"
                            data-hover-tip={asset.trashedFromPath ?? trashOriginBadgeLabel}
                          >
                            {trashOriginBadgeLabel}
                          </span>
                        )}
                        {showExtension && (
                          <span className="asset-extension">
                            {fileExtensionLabel(asset.displayName)}
                          </span>
                        )}
                        {showThumbnailFailure && (
                          <span className="missing-banner">
                            <Icon name="warning" size={12} />
                            {t("toast.thumbnailFailedBadge")}
                          </span>
                        )}
                        {shouldShowMissingAssetOverlay(asset.availability) && (
                          <span
                            aria-label={
                              corruptAsset
                                ? t("inspector.dataCorrupt")
                                : t("inspector.missing")
                            }
                            data-hover-tip={
                              corruptAsset
                                ? t("inspector.dataCorrupt")
                                : t("inspector.missing")
                            }
                            className="missing-overlay"
                          >
                            {(() => {
                              const affordance = corruptAsset
                                ? corruptAssetAffordance()
                                : missingAssetAffordance();
                              return (
                                <Icon
                                  color={affordance.iconColor}
                                  name={affordance.icon}
                                  size={28}
                                />
                              );
                            })()}
                          </span>
                        )}
                        {asset.deletedAt && (
                          <span
                            className="missing-banner"
                            style={{
                              background: "var(--raised-2)",
                              color: "var(--secondary)",
                              bottom: 6,
                              right: 6,
                            }}
                          >
                            <Icon name="trash" size={12} />
                            {t("inspector.trashed")}
                            {asset.remainingDays !== null &&
                              t("scope.remainingDays", {
                                days: asset.remainingDays,
                              })}
                          </span>
                        )}
                        {showDuration && asset.durationMs != null && (
                          <span className="asset-duration-badge">
                            {formatDuration(asset.durationMs)}
                          </span>
                        )}
                        {asset.sequence && (
                          <span className="asset-duration-badge asset-sequence-badge">
                            {asset.sequence.frameCount}F · {asset.sequence.fps} FPS ·{" "}
                            {formatSequenceDuration(
                              asset.sequence.frameCount,
                              asset.sequence.fps,
                            )}
                          </span>
                        )}
                        {showTypeBadge && typeBadge && (
                          <span className="asset-type-badge">{typeBadge}</span>
                        )}
                      </div>
                      {(renamingThisAsset ||
                        canvasPrefs.fields.name ||
                        canvasPrefs.fields.size ||
                        canvasPrefs.fields.date ||
                        snippetCaption != null ||
                        shouldShowGridDimensions(
                          canvasPrefs.fields,
                          assetViewMode,
                          asset.width,
                          asset.height,
                          { mediaType: asset.mediaType },
                        )) && (
                        <div
                          className={`asset-caption ${assetCaptionAlignClass(canvasPrefs.captionAlign)}`}
                        >
                          {shouldShowGridDimensions(
                            canvasPrefs.fields,
                            assetViewMode,
                            asset.width,
                            asset.height,
                            { mediaType: asset.mediaType },
                          ) &&
                            !renamingThisAsset && (
                              <span className="asset-dimensions">
                                {asset.width} × {asset.height}
                              </span>
                            )}
                          {(canvasPrefs.fields.name || renamingThisAsset) && (
                            <>
                              {renamingThisAsset && assetRenameDialog ? (
                                <span className="asset-inline-rename">
                                  <input
                                    aria-label={t("dialog.rename.fileTitle")}
                                    autoFocus
                                    className="text-field asset-inline-rename-input"
                                    readOnly={assetRenameDialog.submitting}
                                    aria-disabled={assetRenameDialog.submitting || undefined}
                                    onBlur={() => {
                                      void submitAssetRename();
                                    }}
                                    onChange={(event) =>
                                      changeAssetRenameValue(event.target.value)
                                    }
                                    onClick={(event) => event.stopPropagation()}
                                    onFocus={(event) => {
                                      const { baseName } = splitAssetFileName(
                                        event.currentTarget.value,
                                      );
                                      event.currentTarget.setSelectionRange(
                                        0,
                                        baseName.length,
                                      );
                                    }}
                                    onKeyDown={(event) => {
                                      event.stopPropagation();
                                      if (isImeKeyboardEvent(event)) return;
                                      if (event.key === "Enter") {
                                        event.preventDefault();
                                        void submitAssetRename();
                                      } else if (event.key === "Escape") {
                                        event.preventDefault();
                                        cancelAssetRename();
                                      }
                                    }}
                                    onMouseDown={beginInlineRenameTextSelection}
                                    value={assetRenameDialog.value}
                                  />
                                  {assetRenameDialog.error ? (
                                    <span className="asset-inline-rename-error">
                                      {assetRenameDialog.error}
                                    </span>
                                  ) : null}
                                </span>
                              ) : (
                                <strong className="asset-caption-filename" data-hover-tip={asset.displayName}
                                  onDoubleClick={event => {
                                    if (showTrash) return;
                                    event.stopPropagation();
                                    openAssetRename(asset.assetId);
                                  }}>
                                  {renderMiddleEllipsisFilename(asset.displayName, searchValue)}
                                </strong>
                              )}
                            </>
                          )}
                          {snippetCaption != null ? (
                            <span className="search-snippet">
                              {highlightSnippet(snippetCaption)}
                            </span>
                          ) : (canvasPrefs.fields.size ||
                              canvasPrefs.fields.date) ? (
                            <span>
                              {canvasPrefs.fields.size &&
                                formatBytes(asset.byteSize)}
                              {canvasPrefs.fields.size &&
                                canvasPrefs.fields.date &&
                                " · "}
                              {canvasPrefs.fields.date &&
                                formatDate(asset.modifiedAt, locale, t("common.unknownTime"))}
                            </span>
                          ) : null}
                        </div>
                      )}
                      {syncStatus ? <SyncCardStatusBadge status={syncStatus} /> : null}
                    </CardTag>
                    );
                    };
                    return assetRenderSections.map((section) => (
                      <div
                        className={
                          section.label ? "trash-folder-group" : undefined
                        }
                        key={section.key || "__root__"}
                      >
                        {section.label ? (
                          <h3 className="trash-folder-group-header">
                            {section.label}
                          </h3>
                        ) : null}
                        {assetViewMode === "masonry" ? (
                          <MasonryColumns
                            assets={section.assets}
                            layout={visibleBrowseLayout}
                            virtualLayout={visibleVirtualBrowseLayout}
                            cardSize={assetCardSize}
                            renderCard={renderAssetCard}
                            renderLayoutPreview={(entry, renderOptions) =>
                              library ? (
                                <BrowseLayoutPreview
                                  cut={assetCutState.cutAssetIds.has(entry.assetId)}
                                  entry={entry}
                                  fields={canvasPrefs.fields}
                                  libraryId={library.libraryId}
                                  previewArtifactId={
                                    layoutThumbnailArtifacts.libraryId === library.libraryId
                                      ? layoutThumbnailArtifacts.ids.get(entry.assetId)
                                      : undefined
                                  }
                                  syncStatus={
                                    canvasPrefs.fields.badgeSync !== false
                                      ? syncCardStatuses.get(entry.assetId)
                                      : undefined
                                  }
                                  viewMode="masonry"
                                  loadImmediately={renderOptions?.loadImmediately ?? true}
                                  deferUntilVisible={Boolean(virtualBrowseLayout)}
                                />
                              ) : null
                            }
                            captionFields={canvasPrefs.fields}
                            snippetLine={searchSnippets.size > 0}
                            suspendScrollRestoration={
                              Boolean(previewAsset || previewRestoring)
                            }
                          />
                        ) : (
                          <JustifiedAssetRows
                            assets={section.assets}
                            layout={visibleBrowseLayout}
                            virtualLayout={visibleVirtualBrowseLayout}
                            cardSize={assetCardSize}
                            captionFields={canvasPrefs.fields}
                            snippetLine={searchSnippets.size > 0}
                            renderCard={renderAssetCard}
                            renderLayoutPreview={(entry, renderOptions) =>
                              library ? (
                                <BrowseLayoutPreview
                                  cut={assetCutState.cutAssetIds.has(entry.assetId)}
                                  entry={entry}
                                  fields={canvasPrefs.fields}
                                  libraryId={library.libraryId}
                                  previewArtifactId={
                                    layoutThumbnailArtifacts.libraryId === library.libraryId
                                      ? layoutThumbnailArtifacts.ids.get(entry.assetId)
                                      : undefined
                                  }
                                  syncStatus={
                                    canvasPrefs.fields.badgeSync !== false
                                      ? syncCardStatuses.get(entry.assetId)
                                      : undefined
                                  }
                                  viewMode="grid"
                                  loadImmediately={renderOptions?.loadImmediately ?? true}
                                  deferUntilVisible={Boolean(virtualBrowseLayout)}
                                />
                              ) : null
                            }
                          />
                        )}
                      </div>
                    ));
                  })()}
                  </div>
                )}
                {/* Serpent-87pd: invisible tail probe. A jump to the end fills
                    the last window, not pages 0 → 100 → 200. Serpent-6z5r:
                    no spinner or "loading more" copy. */}
                {browsePagination.hasMorePages && (
                  <div
                    ref={browsePagination.sentinelRef}
                    className="browse-load-more"
                    aria-hidden="true"
                  />
                )}
              </>
            ) : (
              <>
                {folderCardRowElement}
                <div className="empty-library">
                <div className="empty-orbit">
                  <Icon name={browseEmptyState.icon} size={24} />
                </div>
                <h1>{t(browseEmptyState.titleKey)}</h1>
                <p>{t(browseEmptyState.detailKey)}</p>
                {browseEmptyState.showImportActions ? (
                  <BrowseEmptyActions
                    disabled={libraryLoading !== null}
                    onImportFiles={() => void importAssets("files")}
                    onImportFolder={() => void importAssets("folder")}
                  />
                ) : null}
              </div>
              </>
            )
          ) : null}
        </div>
        {/* Drop overlay lives outside the scrollable canvas so it stays put
            while the browse grid scrolls (Serpent-ns3r). */}
        {externalDropActive && (
          <div className="external-drop-overlay" role="status">
            <div className="external-drop-overlay-content">
              <Icon name="upload" size={28} />
              <strong>{t("toolbar.dropToImport")}</strong>
              <span>
                {activeCollectionId
                  ? t("toolbar.dropHintWithCollection")
                  : t("toolbar.dropHint")}
              </span>
            </div>
          </div>
        )}
        {workspaceNavigationPending && (
          <div
            aria-hidden="true"
            className="workspace-navigation-hold"
          />
        )}
        </div>
        {library
          ? keptFormatViewers.map((entry) => {
              const isActiveFormatViewer =
                previewUsesFormatViewer && entry.key === activeFormatViewerKeepAliveKey;
              return (
                <ViewerSurface
                  aria-hidden={!isActiveFormatViewer || undefined}
                  aria-label={t("preview.viewPage", { name: entry.value.asset.displayName })}
                  className="workspace-viewer"
                  key={entry.key}
                  role="region"
                  style={isActiveFormatViewer ? undefined : { display: "none" }}
                  tabIndex={-1}
                >
                  <ShellSurface className="preview-modal">
                    <div className="preview-content is-format-viewer-mode">
                      <PluginFormatViewer
                        asset={entry.value.asset}
                        libraryId={library.libraryId}
                        locale={locale}
                        onReady={
                          isActiveFormatViewer
                            ? () => setPreviewCanvasReady(true)
                            : undefined
                        }
                        pluginApi={(window as RendererWindow).serpent?.plugins}
                        view={entry.value.view}
                      />
                    </div>
                  </ShellSurface>
                </ViewerSurface>
              );
            })
          : null}
        {previewAsset && library && api && !previewUsesFormatViewer && (
          <>
          <AssetPreviewModal
            tabImages={tabImages}
            mediaPlaybackMode={mediaPlayback.mode}
            folders={folders}
            linkedFolders={linkedFolders}
            externalStatusBanner={viewerExternalStatusBanner}
            initialViewerSnapshot={consumePendingViewerSnapshot(previewAsset.assetId)}
            onInitialViewerSnapshotConsumed={clearPendingViewerSnapshot}
            onTextDirtyChange={handleViewerTextDirtyChange}
            onMediaPlaybackModeChange={mediaPlayback.changeMode}
            onMediaEnded={(assetId) => void mediaPlayback.ended(assetId)}
            ref={previewModalRef}
            api={api}
            asset={previewAsset}
            bakeImageRotation={bakeImageRotation}
            chromeIdle={viewerChromeIdle}
            canDiskDeleteAsset={!showTrash && previewAsset.deletedAt === null}
            canPermanentDelete={showTrash}
            canRemoveFromCollection={Boolean(activeCollectionId) && !showTrash}
            canTrashAsset={
              previewAsset.locationKind === "managed"
              && previewAsset.deletedAt === null
              && !showTrash
              && !activeCollectionId
            }
            libraryId={library.libraryId}
            navArrowsOnApproach={viewerChromePrefs.navArrowsOnApproach}
            onToggleNavArrowsOnApproach={() => {
              setViewerChromePrefs((current) => ({
                ...current,
                navArrowsOnApproach: !current.navArrowsOnApproach,
              }));
            }}
            onToggleVideoTransportOnApproach={() => {
              setViewerChromePrefs((current) => ({
                ...current,
                videoTransportOnApproach: !current.videoTransportOnApproach,
              }));
            }}
            onDiskDeleteAsset={() => {
              requestSelectionDiskDelete([previewAsset.assetId], []);
            }}
            onPermanentDelete={() => {
              const assetId = previewAsset.assetId;
              void deletePermanentFromTrash([assetId]).then((removed) => {
                if (removed) advanceOpenViewer(assetId);
              });
            }}
            onRemoveFromCollection={() => {
              if (!activeCollectionId) return;
              const assetId = previewAsset.assetId;
              void batchRemoveSelectionFromCollection(activeCollectionId, [assetId]).then((removed) => {
                if (removed) advanceOpenViewer(assetId);
              });
            }}
            onTrashAsset={() => {
              const assetId = previewAsset.assetId;
              void trashManagedAssets([assetId]).then(() => {
                advanceOpenViewer(assetId);
              });
            }}
            videoTransportOnApproach={viewerChromePrefs.videoTransportOnApproach}
            onChromeActivity={onViewerChromeActivity}
            onSetColorSpace={(assetId, colorSpace) => {
              void persistAssetColorSpace(assetId, colorSpace);
            }}
            onUpdateSpriteSheet={(assetId, spriteSheet) => {
              void handleUpdateSpriteSheet(assetId, spriteSheet);
            }}
            onClose={() => {
              void confirmLeaveDirtyPluginView({ activeFormatViewerOnly: true }).then((ok) => {
                if (ok) void closeAssetPreview();
              });
            }}
            onInfoNotice={setNotice}
            onOnlineAssetConverted={(convertedAsset) => {
              setPreviewAsset((current) =>
                current?.assetId === convertedAsset.assetId ? convertedAsset : current,
              );
              void reloadCurrentContent();
            }}
            onOnlineFrameSaved={() => {
              void reloadCurrentContent();
            }}
            onOpenNetworkSettings={() => {
              void closeAssetPreview(false);
              setAppSettingsCategory("network");
              setAppSettingsOpen(true);
            }}
            onNext={
              !previewUsesFormatViewer && previewIndex >= 0 && previewIndex < visibleAssets.length - 1
                ? () => navigateAssetPreview(visibleAssets[previewIndex + 1]!)
                : undefined
            }
            onPrevious={
              !previewUsesFormatViewer && previewIndex > 0
                ? () => navigateAssetPreview(visibleAssets[previewIndex - 1]!)
                : undefined
            }
            pluginApi={(window as RendererWindow).serpent?.plugins}
            pluginContributionRefreshKey={pluginContributionRefreshKey}
          />
          </>
        )}
      </section>
      <InspectorPanel
        aiContent={
          aiContent?.assetId === selectedAsset?.assetId ? aiContent : null
        }
        aiAnalyzing={aiAnalyzing}
        descriptionIsAi={descriptionIsAi}
        showAiBadges={aiUiPrefs.showAiBadges}
        allAssetCount={allAssetCount}
        allTags={tags}
        api={api}
        assetMetadata={assetMetadata}
        automaticPaletteRatios={automaticPaletteRatios}
        displayedPalette={displayedPalette}
        gifAutoPlay={canvasPrefs.gifAutoPlay}
        editDescription={editDescription}
        editFavorite={editFavorite}
        editRating={editRating}
        editSourceUrl={editSourceUrl}
        editAuthor={editAuthor}
        folderCount={folders.length}
        folderInspector={folderInspector ? {
          entries: folderInspector.entries,
          appearance: folderInspectorAppearance,
          byteSize: folderInspector.byteSize,
          onRelinkFolder: (folderId) => void relinkFolder(folderId),
        } : null}
        handleFavoriteToggle={handleFavoriteToggle}
        handleMetadataDescriptionInput={handleMetadataDescriptionInput}
        handleMetadataDescriptionSave={handleMetadataDescriptionSave}
        handleRatingClick={handleRatingClick}
        handleSourceUrlInput={handleSourceUrlInput}
        handleSourceUrlSave={handleSourceUrlSave}
        handleAuthorInput={handleAuthorInput}
        handleAuthorSave={handleAuthorSave}
        library={library}
        loadMetadata={loadMetadata}
        onAssignTagToAsset={(tagId) => void handleInspectorAssignTag(tagId)}
        onCreateAndAssignTag={(tagName) => void handleInspectorCreateAndAssignTag(tagName)}
        onApplyTagNames={handleInspectorApplyTagNames}
        onOpenSourceUrl={handleOpenSourceUrl}
        onSaveSpriteSheet={
          selectedAsset
            ? (spriteSheet) => {
                void handleUpdateSpriteSheet(selectedAsset.assetId, spriteSheet);
              }
            : undefined
        }
        onPaletteColorCopy={(color, copied) => {
          if (copied) {
            setNotice(t("toast.colorCopiedAlt", { color }));
          } else {
            setError(t("toast.colorCopyUnavailable"));
          }
        }}
        onRemoveTagFromAsset={handleInspectorRemoveTag}
        onFilterTag={(tagId) => void chooseTag(tagId)}
        onRenameTag={handleRenameTagInManagement}
        selectedAsset={selectedAsset}
        selectedAssetIds={selectedAssetIds}
        selectedAssets={selectedAssets}
        multiEdit={multiEdit}
        versionConflict={versionConflict}
        pluginApi={(window as RendererWindow).serpent?.plugins}
        libraryId={library?.libraryId}
        pluginContributionRefreshKey={pluginContributionRefreshKey}
        extractedMetadataRefreshKey={extractedMetadataRefreshKey}
      />
      <OnlineLinkDialog
        busy={onlineLinkDialog.busy}
        initialTitle={onlineLinkDialog.initialTitle}
        initialUrl={onlineLinkDialog.initialUrl}
        onClose={() => {
          if (!onlineLinkDialog.busy) {
            setOnlineLinkDialog({ open: false, initialUrl: "", initialTitle: "", folderId: null, busy: false });
          }
        }}
        onSubmit={handleSubmitOnlineLink}
        open={onlineLinkDialog.open}
      />
      <ImageSequenceDialog
        count={
          imageSequenceDialog?.mode === "update"
            ? imageSequenceDialog.frameCount ?? 0
            : imageSequenceDialog?.assetIds.length ?? 0
        }
        error={imageSequenceDialog?.error}
        fps={imageSequenceDialog?.fps ?? DEFAULT_IMAGE_SEQUENCE_FPS}
        mode={imageSequenceDialog?.mode}
        onCancel={() => setImageSequenceDialog(null)}
        onFpsChange={(fps) =>
          setImageSequenceDialog((current) =>
            current ? { ...current, fps, error: null } : current,
          )
        }
        onSubmit={() =>
          void (
            imageSequenceDialog?.mode === "update"
              ? updateImageSequenceFps()
              : createSelectedImageSequence()
          )
        }
        open={imageSequenceDialog !== null}
        submitting={imageSequenceDialog?.submitting}
      />
      {linkedRulesEditor && (
        <LinkedRulesDialog
          name={linkedRulesEditor.name}
          initialRules={linkedRulesEditor.rules}
          onClose={() => setLinkedRulesEditor(null)}
          onSave={(finalRules) => void saveLinkedRules(finalRules)}
        />
      )}
      {managedFolderToLinkedMove && (
        <div className="dialog-backdrop" role="presentation">
          <DialogShell
            className="create-dialog confirmation-dialog"
            description={t("dialog.managedFolderToLinked.summary", {
              folder: managedFolderToLinkedMove.folderName,
              count: managedFolderToLinkedMove.assetCount,
              target: managedFolderToLinkedMove.targetName,
            })}
            dialogId="managed-folder-to-linked-dialog"
            onRequestClose={() => {
              if (!managedFolderToLinkedMove.submitting) setManagedFolderToLinkedMove(null);
            }}
            title={t("dialog.managedFolderToLinked.title")}
          >
            <div className="dialog-actions">
              <button
                className="secondary-button"
                disabled={managedFolderToLinkedMove.submitting}
                onClick={() => setManagedFolderToLinkedMove(null)}
                type="button"
              >
                {t("common.cancel")}
              </button>
              <button
                className="primary-button"
                data-dialog-default-action="true"
                disabled={managedFolderToLinkedMove.submitting}
                onClick={() => void confirmManagedFolderMoveToLinked()}
                type="button"
              >
                {managedFolderToLinkedMove.submitting
                  ? t("dialog.managedFolderToLinked.moving")
                  : t("dialog.managedFolderToLinked.continue")}
              </button>
            </div>
          </DialogShell>
        </div>
      )}
      {convertLinkedDialog.folderId && (
        <ConvertLinkedDialog
          folderName={convertLinkedDialog.name}
          folders={folders}
          targetFolderId={convertLinkedDialog.targetFolderId}
          onCancel={() =>
            setConvertLinkedDialog({
              folderId: "",
              name: "",
              targetFolderId: "",
            })
          }
          onConfirm={() => void convertLinkedToManaged()}
          onTargetChange={(targetFolderId) =>
            setConvertLinkedDialog((current) => ({
              ...current,
              targetFolderId,
            }))
          }
        />
      )}
      {restoreDialog && (
        <RestoreDialog
          assetIds={restoreDialog.assetIds}
          folders={folders}
          target={restoreDialog.target}
          conflictStrategy={restoreDialog.conflictStrategy}
          onTargetChange={(target) =>
            setRestoreDialog((current) =>
              current ? { ...current, target } : current,
            )
          }
          onStrategyChange={(strategy) =>
            setRestoreDialog((current) =>
              current ? { ...current, conflictStrategy: strategy } : current,
            )
          }
          onConfirm={() => void restoreTrashedAssets()}
          onCancel={() => setRestoreDialog(null)}
        />
      )}
      {moveDialog && (
        <MoveDialog
          assetIds={moveDialog.assetIds}
          folderIds={moveDialog.folderIds}
          folders={folders}
          linkedFolders={
            moveDialog.assetIds.length > 0 && moveDialog.folderIds.length === 0
              ? (() => {
                  const rootNames = new Map(
                    linkedFolders
                      .filter((folder) => (folder.relativePath ?? "") === "")
                      .map((folder) => [folder.folderId, folder.displayName]),
                  );
                  return linkedFolders.map((folder) => {
                    const rootName =
                      (folder.linkedFolderId
                        ? rootNames.get(folder.linkedFolderId)
                        : undefined) ?? folder.displayName;
                    return {
                      folderId: folder.folderId,
                      name: folder.displayName,
                      relativePath:
                        (folder.relativePath ?? "") === ""
                          ? rootName
                          : `${rootName}/${folder.relativePath}`,
                      assetCount: folder.assetCount,
                    };
                  });
                })()
              : undefined
          }
          targetFolderId={moveDialog.targetFolderId}
          conflictStrategy={moveDialog.conflictStrategy}
          folderOnly={
            moveDialog.folderIds.length > 0 && moveDialog.assetIds.length === 0
          }
          onTargetChange={(folderId) =>
            setMoveDialog((current) =>
              current ? { ...current, targetFolderId: folderId } : current,
            )
          }
          onStrategyChange={(strategy) =>
            setMoveDialog((current) =>
              current ? { ...current, conflictStrategy: strategy } : current,
            )
          }
          onConfirm={() => void moveManagedAssets()}
          onCancel={() => setMoveDialog(null)}
        />
      )}
      <CollectionEditorDialog
        open={collectionEditor !== null}
        description={collectionEditor?.description ?? ""}
        coverAssetId={collectionEditor?.coverAssetId ?? ""}
        assetOptions={visibleAssets.map((asset) => ({
          assetId: asset.assetId,
          displayName: asset.displayName,
        }))}
        onDescriptionChange={(d) =>
          setCollectionEditor((current) =>
            current ? { ...current, description: d } : current,
          )
        }
        onCoverAssetChange={(id) =>
          setCollectionEditor((current) =>
            current ? { ...current, coverAssetId: id } : current,
          )
        }
        onSave={() => void saveCollectionDetails()}
        onCancel={() => setCollectionEditor(null)}
      />
      <FolderCoverPickerDialog
        open={folderCoverPicker !== null}
        libraryId={library?.libraryId ?? null}
        selectedAssetId={folderCoverPicker?.assetId ?? ""}
        pageSize={FOLDER_COVER_PICKER_PAGE_SIZE}
        loadPage={loadFolderCoverPickerPage}
        onSelect={(assetId) =>
          setFolderCoverPicker((current) =>
            current ? { ...current, assetId } : current,
          )
        }
        onConfirm={applyFolderCoverFromLibrary}
        onCancel={() => setFolderCoverPicker(null)}
      />
      {library && api ? (
        <LibraryResourcePickerDialog
          allowedExtensions={["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "avif"]}
          api={api}
          folders={folders}
          libraryId={library.libraryId}
          linkedFolders={linkedFolders}
          mode="asset"
          onClose={() => setCustomCoverPickerAssetId(null)}
          onSelectAsset={applyAssetCustomCoverFromLibrary}
          open={customCoverPickerAssetId !== null}
          title={t("command.asset.customCoverPickerTitle")}
        />
      ) : null}
      <RenameDialog
        open={renameTarget !== null}
        kind={renameTarget?.kind ?? "collection"}
        currentName={renameTarget?.name ?? ""}
        onNameChange={(name) =>
          setRenameTarget((current) =>
            current ? { ...current, name } : current,
          )
        }
        onSave={() => {
          if (!renameTarget) return;
          if (renameTarget.kind === "collection")
            void renameCollection();
          else {
            const target = renameTarget;
            setRenameTarget(null);
            void renameSmartCollection(target.id, target.name);
          }
        }}
        onCancel={() => setRenameTarget(null)}
      />
      <AppSettingsDialog
        activeCategory={appSettingsCategory}
        requestedPluginSettings={requestedPluginSettings}
        onOpenLibraryAiSettings={
          library
            ? () => {
                setAppSettingsOpen(false);
                setLibrarySettingsInitialCategory("ai");
                setLibrarySettingsOpen(true);
              }
            : undefined
        }
        onOpenLibrarySemanticSettings={
          library
            ? () => {
                setAppSettingsOpen(false);
                setLibrarySettingsInitialCategory("semantic");
                setLibrarySettingsOpen(true);
              }
            : undefined
        }
        requestCloseRef={appSettingsRequestCloseRef}
        aiConfigDirty={aiConfigDirty}
        onDiscardAiDraft={() => {
          setAiConfigDirty(false);
          setAiApiKey("");
          void loadAiConfig();
        }}
        aiConfigPanel={
          <AiConfigDialog
            open={appSettingsOpen && appSettingsCategory === "ai"}
            variant="embedded"
            aiAnalysisEnabled={aiAnalysisEnabled}
            onAiAnalysisEnabledChange={(enabled) => {
              setAiAnalysisEnabled(enabled);
              saveAiAnalysisEnabled(enabled);
              if (!enabled && aiAutoAnalyzeEnabled) {
                commitAiPreference({ autoAnalyzeEnabled: false });
              }
            }}
            onDirtyChange={setAiConfigDirty}
            apiKey={aiApiKey}
            profiles={aiProfiles}
            activeProfileId={aiActiveProfileId}
            profileDraftId={aiProfileDraftId}
            profileName={aiProfileName}
            apiFormat={aiApiFormat}
            model={aiModel}
            baseUrl={aiBaseUrl}
            languages={aiLanguages}
            concurrencyLimit={aiConcurrencyLimit}
            maxAnalysisImageEdgePx={aiMaxAnalysisImageEdgePx}
            hasKey={aiDraftHasKey}
            descriptionEnabled={aiDescriptionEnabled}
            tagsEnabled={aiTagsEnabled}
            ratingEnabled={aiRatingEnabled}
            forceExistingTags={aiForceExistingTags}
            analysisSettings={aiAnalysisSettings}
            disclaimerAccepted={aiDisclaimerAccepted}
            autoAnalyzeEnabled={aiAutoAnalyzeEnabled}
            connectionState={aiDraftConnectionState}
            connectionReason={aiDraftConnectionReason}
            onApiKeyChange={setAiApiKey}
            onProfileNameChange={setAiProfileName}
            onNewProfile={beginNewAiProfile}
            onSelectProfile={selectAiProfile}
            onActivateProfile={(id) => void activateAiProfile(id)}
            onDeleteProfile={(id) => void removeAiProfile(id)}
            onClearCredential={() => void clearAiProfileCredential()}
            onApiFormatChange={setAiApiFormat}
            onModelChange={setAiModel}
            onBaseUrlChange={setAiBaseUrl}
            onLanguagesChange={(languages) => commitAiPreference({ languages })}
            onConcurrencyLimitChange={commitAiConcurrencyLimit}
            onMaxAnalysisImageEdgePxChange={commitAiMaxAnalysisImageEdgePx}
            onDescriptionEnabledChange={(descriptionEnabled) =>
              commitAiPreference({ descriptionEnabled })
            }
            onTagsEnabledChange={(tagsEnabled) =>
              commitAiPreference({ tagsEnabled })
            }
            onRatingEnabledChange={(ratingEnabled) =>
              commitAiPreference({ ratingEnabled })
            }
            onForceExistingTagsChange={(forceExistingTags) =>
              commitAiPreference({ forceExistingTags })
            }
            onAnalysisSettingsChange={updateAiAnalysisSettingsDraft}
            onCommitAnalysisSettingsPatch={commitAiAnalysisSettingsPatch}
            onDisclaimerAcceptedChange={(disclaimerAccepted) =>
              commitAiPreference({ disclaimerAccepted })
            }
            onAutoAnalyzeEnabledChange={(autoAnalyzeEnabled) =>
              commitAiPreference({ autoAnalyzeEnabled })
            }
            saveVerifying={aiSaveVerifying}
            onClose={() => {
              if (aiSaveVerifying) return;
              setAiApiKey("");
              // Keep global connection state for heartbeat / context menu
              // (Serpent-rsbt); re-sync from stored credentials after draft edits.
              void probeStoredAiConnection();
            }}
            onSave={() => void saveAiConfig()}
            onTestConnection={testAiConnectionFromDialog}
            onFetchModels={fetchAiModelsFromDialog}
          />
        }
        aiUiPrefs={aiUiPrefs}
        autoDetectImageSequences={imageSequencePrefs.autoDetectOnImport}
        imageSequenceDetectionEnabled={imageSequencePrefs.detectionEnabled}
        navArrowsOnApproach={viewerChromePrefs.navArrowsOnApproach}
        onToggleNavArrowsOnApproach={() => {
          setViewerChromePrefs((current) => ({
            ...current,
            navArrowsOnApproach: !current.navArrowsOnApproach,
          }));
        }}
        onToggleShowMissingLinkedFiles={() => {
          const next = !showMissingLinkedFiles;
          setShowMissingLinkedFiles(next);
          writeShowMissingLinkedFiles(next, globalThis.localStorage);
          const pending = shellApi?.setShowMissingLinkedFiles(next) ?? Promise.resolve();
          showMissingLinkedPublishRef.current = pending;
          void pending.then(() => {
            if (!library) return;
            void loadContent(library, assetScope, {
              trashMode: showTrash,
              discovery: currentQueryDefinition(),
              showIgnored: showIgnoredItems,
            });
          });
        }}
        onToggleVideoTransportOnApproach={() => {
          setViewerChromePrefs((current) => ({
            ...current,
            videoTransportOnApproach: !current.videoTransportOnApproach,
          }));
        }}
        showMissingLinkedFiles={showMissingLinkedFiles}
        videoTransportOnApproach={viewerChromePrefs.videoTransportOnApproach}
        canvasPrefs={canvasPrefs}
        onActiveCategoryChange={setAppSettingsCategory}
        onClose={() => {
          setAppSettingsOpen(false);
          setAppSettingsCategory("general");
          if (returnToOpenSyncLibrary) {
            setReturnToOpenSyncLibrary(false);
            setOpenSyncLibraryOpen(true);
          }
        }}
        onSetViewMode={(mode) => {
          setCanvasPrefs((p) => ({ ...p, viewMode: mode }));
        }}
        onSetCaptionAlign={(align) => {
          setCanvasPrefs((p) => ({ ...p, captionAlign: align }));
        }}
        onToggleField={(field) => {
          setCanvasPrefs((p) => ({
            ...p,
            fields: { ...p.fields, [field]: !p.fields[field] },
          }));
        }}
        onToggleHoverAudioPlay={() => {
          setCanvasPrefs((p) => ({ ...p, hoverAudioPlay: !p.hoverAudioPlay }));
        }}
        onToggleHoverVideoSound={() => {
          setCanvasPrefs((p) => ({ ...p, hoverVideoSound: !p.hoverVideoSound }));
        }}
        onToggleGifAutoPlay={() => {
          setCanvasPrefs((p) => ({ ...p, gifAutoPlay: !p.gifAutoPlay }));
        }}
        onToggleOpenAssetInNewTab={() => {
          setCanvasPrefs((p) => ({
            ...p,
            openAssetInNewTab: !p.openAssetInNewTab,
          }));
        }}
        audioPreviewPrefersCover={audioPreviewPrefersCover}
        onAudioPreviewPrefersCoverChange={applyAudioPreviewPreference}
        bakeImageRotation={bakeImageRotation}
        onBakeImageRotationChange={applyBakeImageRotation}
        onToggleShowAiBadges={() => {
          setAiUiPrefs((p) => ({ ...p, showAiBadges: !p.showAiBadges }));
        }}
        onToggleAutoDetectImageSequences={() => {
          setImageSequencePrefs((p) => ({
            ...p,
            autoDetectOnImport: !p.autoDetectOnImport,
          }));
        }}
        onToggleImageSequenceDetection={() => {
          setImageSequencePrefs((p) => ({
            ...p,
            detectionEnabled: !p.detectionEnabled,
          }));
        }}
        onOpenAppLog={openAppLog}
        onOpenExtensionReleases={() => {
          void shellApi?.openExternalUrl(
            "https://github.com/dolag233/Serpent-Extension/releases/latest",
          );
        }}
        pluginApi={(window as RendererWindow).serpent?.plugins}
        pluginContributionRefreshKey={pluginContributionRefreshKey}
        libraryId={library?.libraryId}
        mcpApi={(window as RendererWindow).serpent?.mcp}
        networkApi={(window as RendererWindow).serpent?.network}
        open={appSettingsOpen}
        embeddingServicesApi={api ?? undefined}
        syncServerCallbacks={{
          async syncListServers() {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncListServers();
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncSaveServer(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncSaveServer(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncDeleteServer(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncDeleteServer(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true };
          },
          async syncProbe(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncProbe(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
        }}
      />
      <LibrarySettingsDialog
        key={`${library?.libraryId ?? "none"}:${librarySettingsOpen ? "open" : "closed"}:${librarySettingsInitialCategory}`}
        library={library}
        open={librarySettingsOpen}
        requestCloseRef={librarySettingsRequestCloseRef}
        initialCategory={librarySettingsInitialCategory}
        gitignoreContent={gitignoreContent}
        onClose={() => {
          setLibrarySettingsOpen(false);
          setLibrarySettingsInitialCategory("general");
        }}
        onSaveName={async (name) => {
          if (!api || !library) return;
          const result = await api.rename({ libraryId: library.libraryId, displayName: name });
          if (!result.ok) {
            setError(messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")));
            return;
          }
          setLibrary(result.value);
          setNotice(t("toast.librarySettingsSaved"));
        }}
        onSaveGitignore={async (content) => {
          if (!api || !library) return;
          const result = await api.setGitignore({ libraryId: library.libraryId, content });
          if (!result.ok) {
            setError(messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")));
            return;
          }
          setGitignoreContent(result.value.content);
          setNotice(t("toast.librarySettingsSaved"));
          await reloadCurrentContent();
        }}
        onPreviewGitignore={async (content) => {
          if (!api || !library) return null;
          const result = await api.previewGitignore({ libraryId: library.libraryId, content });
          if (!result.ok) return null;
          return result.value;
        }}
        onRegenerateThumbnails={async (mode) => {
          if (!api || !library) return { ok: false, message: t("common.unavailable") };
          const result = await api.regenerateThumbnails({ libraryId: library.libraryId, mode });
          if (!result.ok) {
            return {
              ok: false,
              message: messageForPublicError(result.error, locale, t("settings.thumbnailsRegenerateFailed")),
            };
          }
          if (result.value.queued > 0) {
            setNotice(
              t("settings.thumbnailsQueuedSummary", {
                queued: result.value.queued,
                skipped: result.value.skipped,
              }),
            );
          }
          return { ok: true, value: result.value };
        }}
        syncCallbacks={{
          async syncListServers() {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncListServers();
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncProbe(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncProbe(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncPreview(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncPreview(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncRun(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const startedAt = Date.now();
            syncRunStartedAtRef.current = startedAt;
            const result = await api.syncRun(input);
            if (!result.ok) {
              syncRunStartedAtRef.current = null;
              playTaskCompletionSound(startedAt);
              const errMsg = messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed"));
              setSyncLastError(errMsg);
              return { ok: false, message: errMsg };
            }
            setSyncLastError(null);
            return { ok: true, value: result.value };
          },
          async syncSaveBinding(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncSaveBinding(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            if (input.enabled !== undefined) {
              setSyncBindingStatus(input.enabled ? "enabled" : "disabled");
            }
            return { ok: true };
          },
          async syncGetBinding(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncGetBinding(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
        }}
        syncProgress={syncProgress}
        onOpenGlobalAiSettings={() => {
          setLibrarySettingsOpen(false);
          setAppSettingsCategory("ai");
          setAppSettingsOpen(true);
        }}
        onOpenAppSemanticSettings={() => {
          setLibrarySettingsOpen(false);
          setAppSettingsCategory("semantic-search");
          setAppSettingsOpen(true);
        }}
        onLibraryAiSaved={(effective) => {
          setLibraryAiBinding(effective);
          setAiConnectionState("idle");
          void loadAiConfig(effective.libraryId);
        }}
        aiCallbacks={{
          async getLibraryAiState(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const configResult = await api.getAiConfig({ libraryId: input.libraryId });
            if (!configResult.ok) {
              return {
                ok: false,
                message: messageForPublicError(configResult.error, locale, t("settings.libraryAi.loadFailed")),
              };
            }
            let effective = configResult.value.libraryBinding ?? null;
            if (!effective) {
              const libResult = await api.getLibraryAiConfig({ libraryId: input.libraryId });
              if (!libResult.ok) {
                return {
                  ok: false,
                  message: messageForPublicError(libResult.error, locale, t("settings.libraryAi.loadFailed")),
                };
              }
              effective = libResult.value;
            }
            const cfg = configResult.value;
            const globalLanguages: AiLanguageId[] = cfg.languages?.length
              ? [cfg.languages[0]!]
              : ["zh-CN"];
            return {
              ok: true,
              value: {
                global: {
                  profiles: cfg.profiles,
                  activeProfileId: cfg.activeProfileId,
                  apiFormat: cfg.apiFormat,
                  model: cfg.model,
                  baseUrl: cfg.baseUrl,
                  hasKey: cfg.hasKey,
                  maxAnalysisImageEdgePx: cfg.maxAnalysisImageEdgePx,
                  enabledFields: cfg.enabledFields,
                  analysisSettings: toWireAiAnalysisSettings(
                    normalizeAiAnalysisSettings(cfg.analysisSettings),
                  ),
                  languages: globalLanguages,
                  autoAnalyzeEnabled: cfg.autoAnalyzeEnabled,
                  disclaimerAccepted: cfg.disclaimerAccepted,
                },
                effective,
              },
            };
          },
          async saveLibraryAiConfig(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.setLibraryAiConfig(input);
            if (!result.ok) {
              return {
                ok: false,
                message: messageForPublicError(result.error, locale, t("settings.libraryAi.saveFailed")),
              };
            }
            return { ok: true, value: result.value };
          },
          async testAiConnection(input) {
            if (!api) return { success: false, reason: t("aiConfig.testFailed") };
            const result = await api.testAiConnection(input);
            if (!result.ok) {
              return {
                success: false,
                reason: messageForPublicError(result.error, locale, t("aiConfig.testFailed")),
              };
            }
            return result.value;
          },
          async fetchAiModels(input) {
            if (!api) return { models: [], reason: t("aiConfig.fetchModelsFailed") };
            const result = await api.listAiModels(input);
            if (!result.ok) {
              return {
                models: [],
                reason: messageForPublicError(result.error, locale, t("aiConfig.fetchModelsFailed")),
              };
            }
            return result.value;
          },
        }}
        embeddingIndex={embeddingBound ? embeddingIndex : null}
        embeddingCallbacks={{
          async listServices() {
            if (!api) return { ok: false };
            const result = await api.embeddingListServices();
            if (!result.ok || !result.value) return { ok: false };
            return { ok: true, value: result.value };
          },
          async installStatus() {
            if (!api) return { ok: false };
            const result = await api.embeddingInstallStatus();
            if (!result.ok) return { ok: false };
            return { ok: true, value: result.value };
          },
          async getBinding(input) {
            if (!api) return { ok: false };
            const result = await api.embeddingGetBinding(input);
            if (!result.ok) return { ok: false };
            return { ok: true, value: result.value };
          },
          async saveBinding(input) {
            if (!api) return { ok: false };
            const result = await api.embeddingSaveBinding(input);
            if (!result.ok) return { ok: false };
            return { ok: true };
          },
          async rebuildIndex(input) {
            if (!api) return { ok: false };
            const result = await api.embeddingIndexStatus({
              libraryId: input.libraryId, modelId: input.modelId, run: true, restart: false, rebuild: true,
            });
            return result.ok ? { ok: true } : { ok: false };
          },
        }}
      />
      <OpenSyncLibraryDialog
        callbacks={{
          async syncListServers() {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncListServers();
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncListRemoteLibraries(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncListRemoteLibraries(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncPreflightOpenRemoteLibrary(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncPreflightOpenRemoteLibrary(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncOpenRemoteLibrary(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncOpenRemoteLibrary(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true, value: result.value };
          },
          async syncCancelOpenRemoteLibrary(input) {
            if (!api) return { ok: false, message: t("common.unavailable") };
            const result = await api.syncCancelOpenRemoteLibrary(input);
            if (!result.ok) return { ok: false, message: messageForPublicError(result.error, locale, t("toast.librarySettingsSaveFailed")) };
            return { ok: true };
          },
        }}
        onOpenSyncSettings={() => {
          setOpenSyncLibraryOpen(false);
          setReturnToOpenSyncLibrary(true);
          setAppSettingsCategory("sync");
          setAppSettingsOpen(true);
        }}
        syncProgress={syncProgress}
        onClose={() => setOpenSyncLibraryOpen(false)}
        onOpened={(opened) => {
          void (async () => {
            if (!api) return;
            await runLibraryOpenPipeline(
              "opening",
              () => Promise.resolve({ ok: true, value: opened }),
              t("toast.openRecentFailed"),
            );
          })();
        }}
        open={openSyncLibraryOpen}
      />
      <AppLogDialog
        automationCorrelationId={appLogAutomationCorrelationId}
        entries={appLogEntries}
        errorCode={appLogErrorCode}
        loading={appLogLoading}
        onClose={() => setAppLogOpen(false)}
        onAutomationCorrelationIdChange={setAppLogAutomationCorrelationId}
        onRefresh={() => void refreshAppLog()}
        onReveal={revealAppLog}
        open={appLogOpen}
      />
      {library?.recovery && (
        <LibraryRecoveryDialog
          onClose={() => setLibraryRecoveryDialogOpen(false)}
          onRevealReport={() => void revealRecoveryReport()}
          open={libraryRecoveryDialogOpen}
          recovery={library.recovery}
        />
      )}
      <ScriptSandboxPreviewDialog
        automation={automationApi}
        libraryId={library?.libraryId ?? null}
        selectedAssetIds={previewAsset ? [previewAsset.assetId] : selectedAssetIds}
        onClose={() => {
          setScriptSandboxPreviewOpen(false);
        }}
        onExecutionSettled={() => refreshAfterAutomationScript()}
        onOpenExecutionLog={(logId) => {
          setScriptSandboxPreviewOpen(false);
          openAppLog(logId);
        }}
        open={scriptSandboxPreviewOpen}
      />
      <FindDuplicatesDialog
        api={api}
        libraryId={library?.libraryId ?? null}
        onCleaned={async (count) => {
          setNotice(t("dialog.findDuplicates.cleanedToast", { count }));
          await refreshAfterAutomationScript();
        }}
        onClose={() => {
          setFindDuplicatesTarget(null);
        }}
        open={findDuplicatesTarget !== null && library !== null}
        showIgnored={showIgnoredItems}
        targetFolderId={findDuplicatesTarget?.folderId ?? null}
        targetFolderName={findDuplicatesTarget?.folderName ?? ""}
      />
      <AboutDialog
        open={aboutOpen}
        version={SERPENT_VERSION}
        onClose={() => setAboutOpen(false)}
        updateCheck={appUpdateCheck}
        updateInstall={appUpdateInstall}
        updateChecking={appUpdateChecking}
        updateInstalling={appUpdateInstalling}
        updateProgress={appUpdateProgress}
        onCheckForUpdates={() => void checkForAppUpdates()}
        onDownloadAndInstall={() => void downloadAndInstallAppUpdate()}
        onCancelDownload={cancelAppUpdateDownload}
        onOpenGitHub={() => {
          const bridge = (window as RendererWindow).serpent?.shell;
          if (!bridge?.openExternalUrl) return;
          void bridge.openExternalUrl("https://github.com/dolag233/Serpent");
        }}
        onOpenChangelog={openReleaseNotes}
        onOpenReleaseNotes={(url) => {
          const bridge = (window as RendererWindow).serpent?.shell;
          if (!bridge?.openExternalUrl) return;
          void bridge.openExternalUrl(url);
        }}
      />
      <ReleaseNotesDialog
        key={`${SERPENT_VERSION}:${releaseNotesOpen ? "open" : "closed"}`}
        currentVersion={SERPENT_VERSION}
        onClose={() => {
          setReleaseNotesOpen(false);
          setReleaseNotesAutoOpened(false);
        }}
        open={releaseNotesOpen}
        openedAfterUpdate={releaseNotesAutoOpened}
      />
      <OpenSourceLicensesDialog
        open={openSourceLicensesOpen}
        onClose={() => setOpenSourceLicensesOpen(false)}
      />
      {smartCollectionSettings ? (
        <SmartCollectionSettingsDialog
          key={smartCollectionSettings.collectionId}
          onClose={() => setSmartCollectionSettings(null)}
          onRename={async (collectionId, name) => {
            await renameSmartCollection(collectionId, name);
            setSmartCollectionSettings((current) =>
              current && current.collectionId === collectionId
                ? { ...current, name }
                : current,
            );
          }}
          onSaveCurrentQuery={async (collectionId) => {
            await updateSmartCollectionQuery(collectionId);
          }}
          target={smartCollectionSettings}
        />
      ) : null}
      <CreateDialog
        busy={busy}
        open={dialog === "library"}
        phase={createLibraryPhase}
        required={!library}
        value={dialogValue}
        onValueChange={setDialogValue}
        onBeginCreate={() => {
          setDialogValue(t("shell.myLibrary"));
          setCreateLibraryPhase("form");
        }}
        onBackToStart={() => {
          if (createLibraryPhase === "eagle") {
            cancelEagleInspectFlow();
            if (library) setDialog(null);
            return;
          }
          if (createLibraryPhase === "billfish") {
            cancelBillfishInspectFlow();
            if (library) setDialog(null);
            return;
          }
          if (library) {
            setDialog(null);
            return;
          }
          setCreateLibraryPhase("start");
        }}
        onSubmit={() => {
          if (createLibraryPhase === "eagle") {
            void submitEagleLibraryName();
            return;
          }
          if (createLibraryPhase === "billfish") {
            void submitBillfishLibraryName();
            return;
          }
          void runLibraryOperation("create");
        }}
        onCancel={() => {
          if (createLibraryPhase === "eagle") {
            cancelEagleInspectFlow();
          }
          if (createLibraryPhase === "billfish") {
            cancelBillfishInspectFlow();
          }
          setDialog(null);
          setCreateLibraryPhase("start");
        }}
        onOpenExisting={() => {
          // Keep the required no-library surface mounted while the native
          // picker is open. This avoids the auto-open effect racing a cancel
          // and makes the action visibly await the selected library. When a
          // library is already open, the menu dialog can close immediately.
          if (library) setDialog(null);
          void runLibraryOperation("open");
        }}
        onImportLibrary={() => {
          setDialog(null);
          setImportLibraryChooserOpen(true);
        }}
        onOpenRecent={(path) => {
          setDialog(null);
          void openRecentLibrary(path);
        }}
        onForgetRecent={(path) => {
          void forgetRecentLibrary(path);
        }}
        onRelinkRecent={(path) => {
          void relinkRecentLibrary(path);
        }}
        recentLibraries={recentLibraries}
      />
      {exportDialogOpen && (
        <ExportDialog
          open={exportDialogOpen}
          exporting={
            exportProgress !== null &&
            !["complete", "cancelled", "failed"].includes(exportProgress.phase)
          }
          onClose={() => setExportDialogOpen(false)}
          onExportFolder={(includeLinked) =>
            void exportLibrary("folder", includeLinked)
          }
          onExportZip={(includeLinked) =>
            void exportLibrary("zip", includeLinked)
          }
        />
      )}
      <OpenLibraryChooserDialog
        open={openLibraryChooserOpen}
        busy={busy}
        recentLibraries={recentLibraries}
        onOpenRecent={(path) => {
          setOpenLibraryChooserOpen(false);
          if (library) setDialog(null);
          void openRecentLibrary(path);
        }}
        onForgetRecent={(path) => void forgetRecentLibrary(path)}
        onRelinkRecent={(path) => void relinkRecentLibrary(path)}
        onCancel={() => setOpenLibraryChooserOpen(false)}
        onOpenSerpent={() => {
          setOpenLibraryChooserOpen(false);
          if (library) setDialog(null);
          void runLibraryOperation("open");
        }}
        onOpenSyncLibrary={() => {
          setOpenLibraryChooserOpen(false);
          setAppSettingsOpen(false);
          setOpenSyncLibraryOpen(true);
        }}
        onOpenEagle={() => {
          setOpenLibraryChooserOpen(false);
          void openEagleLibrary("library");
        }}
        onOpenEaglePack={() => {
          setOpenLibraryChooserOpen(false);
          void openEagleLibrary("pack");
        }}
        onOpenBillfish={() => {
          setOpenLibraryChooserOpen(false);
          void openBillfishLibrary("library");
        }}
        onOpenBillfishPack={() => {
          setOpenLibraryChooserOpen(false);
          void openBillfishLibrary("pack");
        }}
      />
      <ImportLibraryChooserDialog
        open={importLibraryChooserOpen}
        externalKind={library ? "import" : "open"}
        onCancel={() => setImportLibraryChooserOpen(false)}
        onImportFolder={() => {
          setImportLibraryChooserOpen(false);
          void startImport();
        }}
        onImportZip={() => {
          setImportLibraryChooserOpen(false);
          void startImportZip();
        }}
        onOpenEagle={() => {
          setImportLibraryChooserOpen(false);
          void openEagleLibrary("library");
        }}
        onOpenEaglePack={() => {
          setImportLibraryChooserOpen(false);
          void openEagleLibrary("pack");
        }}
        onImportEagle={(opts) => {
          setImportLibraryChooserOpen(false);
          void importEagleLibrary("library", opts);
        }}
        onImportEaglePack={(opts) => {
          setImportLibraryChooserOpen(false);
          void importEagleLibrary("pack", opts);
        }}
        onOpenBillfish={() => {
          setImportLibraryChooserOpen(false);
          void openBillfishLibrary("library");
        }}
        onOpenBillfishPack={() => {
          setImportLibraryChooserOpen(false);
          void openBillfishLibrary("pack");
        }}
        onImportBillfish={(opts) => {
          setImportLibraryChooserOpen(false);
          void importBillfishLibrary("library", opts);
        }}
        onImportBillfishPack={(opts) => {
          setImportLibraryChooserOpen(false);
          void importBillfishLibrary("pack", opts);
        }}
      />
      <BatchLinkedFolderRelinkDialog
        busy={batchLinkedRelinkBusy}
        offlineFolders={extractOfflineLinkedRoots(linkedFolders)}
        onApply={() => void handleApplyBatchLinkedRelink()}
        onChooseBaseDir={(oldPrefix) => void handleChooseBatchLinkedRelinkBaseDir(oldPrefix)}
        onDismiss={() => {
          setBatchLinkedRelinkOpen(false);
          setBatchLinkedRelinkPreview(null);
        }}
        open={batchLinkedRelinkOpen && library !== null}
        preview={batchLinkedRelinkPreview}
      />
      {importValidated && (
        <ImportDialog
          open
          validated={importValidated}
          importing={
            importProgress !== null &&
            !["complete", "cancelled", "failed"].includes(importProgress.phase)
          }
          onClose={() => setImportValidated(null)}
          onImportCopy={() => void completeImportCopy()}
          onImportOpenInPlace={() => void completeImportInPlace()}
          onImportZip={() => {
            setImportValidated(null);
            void startImportZip();
          }}
        />
      )}
      <RelinkPreview
        session={batchRelinkPreview}
        keepMetadata={batchRelinkKeepMetadata}
        onKeepMetadataChange={setBatchRelinkKeepMetadata}
        onApply={() => void applyBatchRelink()}
        onCancel={() => void cancelBatchRelink()}
      />
      <AiConnectionFailureDialog
        failedCount={aiConnectionFailureGate.failedJobIds.length}
        failureCode={aiConnectionFailureGate.failureCode}
        onAbort={onAiConnectionFailureAbort}
        onRetry={handleAiConnectionFailureRetry}
        open={aiConnectionFailureGate.open}
      />
      <FatalAlertDialog
        cancelLabel={fatalAlertAlreadyOpen ? t("common.cancel") : null}
        confirmLabel={fatalAlertAlreadyOpen ? t("common.confirm") : null}
        message={fatalAlertMessage}
        title={fatalDialogTitle}
        onCancel={fatalAlertAlreadyOpen ? dismissAlreadyOpenPrompt : undefined}
        onConfirm={fatalAlertAlreadyOpen ? confirmAlreadyOpenLibrarySwitch : undefined}
        onDismiss={fatalAlertAlreadyOpen ? dismissAlreadyOpenPrompt : dismissFatalAlert}
        onSwitchLibrary={fatalAlertAlreadyOpen ? undefined : openLibraryChooserFromError}
      />
      <CriticalConfirmationDialog
        onDecide={criticalConfirmation.decide}
        request={criticalConfirmation.request}
      />
      {unsavedPluginPrompt && (
        <div className="dialog-backdrop" role="presentation">
          <DialogShell
            className="create-dialog confirmation-dialog"
            description={
              locale.startsWith("zh")
                ? `「${unsavedPluginPrompt.label}」有未保存的内容，切换或关闭将会丢失当前进度。请选择是否保存：`
                : `"${unsavedPluginPrompt.label}" has unsaved changes that will be lost if you leave.`
            }
            dialogId="unsaved-plugin-confirm"
            footer={(
              <div className="dialog-actions">
                <button
                  className="secondary-button"
                  disabled={unsavedPluginPrompt.saving}
                  onClick={() => {
                    const resolver = unsavedPluginPrompt.resolve;
                    setUnsavedPluginPrompt(null);
                    resolver("cancel");
                  }}
                  type="button"
                >
                  {t("common.cancel")}
                </button>
                <button
                  className="secondary-button"
                  disabled={unsavedPluginPrompt.saving}
                  onClick={() => {
                    const resolver = unsavedPluginPrompt.resolve;
                    setUnsavedPluginPrompt(null);
                    resolver("discard");
                  }}
                  type="button"
                >
                  {locale.startsWith("zh") ? "不保存" : "Don't Save"}
                </button>
                <button
                  className="ui-button ui-button--primary"
                  data-dialog-default-action="true"
                  data-dialog-initial-focus="true"
                  disabled={unsavedPluginPrompt.saving}
                  onClick={() => {
                    const current = unsavedPluginPrompt;
                    setUnsavedPluginPrompt((prev) => (prev ? { ...prev, saving: true } : prev));
                    void current.entry.requestSave().then((savedOk) => {
                      if (savedOk) {
                        setUnsavedPluginPrompt(null);
                        current.resolve("save");
                      } else {
                        setUnsavedPluginPrompt((prev) => (prev ? { ...prev, saving: false } : prev));
                        setError(
                          locale.startsWith("zh")
                            ? "保存失败，请检查画板状态后重试。"
                            : "Failed to save changes. Please retry.",
                        );
                      }
                    });
                  }}
                  type="button"
                >
                  {unsavedPluginPrompt.saving
                    ? (locale.startsWith("zh") ? "保存中…" : "Saving…")
                    : (locale.startsWith("zh") ? "保存" : "Save")}
                </button>
              </div>
            )}
            headerActions={(
              <button
                className="dialog-close"
                disabled={unsavedPluginPrompt.saving}
                onClick={() => {
                  const resolver = unsavedPluginPrompt.resolve;
                  setUnsavedPluginPrompt(null);
                  resolver("cancel");
                }}
                type="button"
                {...iconActionAttrs(t("common.close"))}
              >
                <Icon name="close" size={16} />
              </button>
            )}
            onRequestClose={() => {
              if (unsavedPluginPrompt.saving) return;
              const resolver = unsavedPluginPrompt.resolve;
              setUnsavedPluginPrompt(null);
              resolver("cancel");
            }}
            style={{ padding: 0 }}
            title={locale.startsWith("zh") ? "未保存的内容" : "Unsaved Changes"}
          />
        </div>
      )}
      <McpScriptApprovalDialog
        onDecide={mcpScriptApproval.decide}
        request={mcpScriptApproval.request}
      />
      <MediaJobsDialog
        open={mediaJobsOpen && library !== null}
        mediaJobs={mediaJobs}
        mediaJobsLoading={mediaJobsLoading}
        aiJobs={aiJobs}
        embeddingIndex={embeddingSearchReady && embeddingSelectionId ? { modelId: embeddingSelectionId, snapshot: embeddingIndex, modalities: embeddingService?.modalities } : null}
        pluginJobs={pluginJobs}
        importJob={
          importProgress && !["complete", "cancelled", "failed"].includes(importProgress.phase)
            ? {
                active: true,
                phase: importProgress.phase,
                done: importProgress.filesProcessed,
                total: importProgress.totalFiles,
                onCancel: importProgress.cancelable
                  ? () => { void cancelImport("stop"); }
                  : undefined,
              }
            : null
        }
        syncJob={
          syncBindingStatus !== "none"
            ? {
                status:
                  syncProgress && syncProgress.phase !== "complete"
                    ? "syncing"
                    : syncLastError
                      ? "failed"
                      : syncBindingStatus === "enabled"
                        ? "succeeded"
                        : "idle",
                progress: syncDisplay?.ratio,
                detail: syncProgress?.breakdown ? syncDisplay?.detail : syncDisplay?.summary,
                error: syncLastError,
              }
            : null
        }
        onClose={() => setMediaJobsOpen(false)}
        onControlMediaJobs={(action, jobIds) => void controlMediaJobs(action, jobIds)}
        onLoadMoreMediaJobs={() => void loadMoreMediaJobs()}
        onControlAiJobs={(action, jobIds) => void controlAiJobs(action, jobIds)}
        onRevealAppLog={revealAppLog}
        onViewAppLog={openAppLog}
      />
      {/* Unified context menu */}
      <AssetContextMenu
        busy={busy}
        libraryId={library?.libraryId}
        pluginBrowseScope={pluginBrowseScope}
        fetchPluginSelectionOrder={partialSelection ? fetchOrderedSelection : undefined}
        pluginViewerState={pluginViewerState}
        pluginApi={(window as RendererWindow).serpent?.plugins}
        pluginContributionRefreshKey={pluginContributionRefreshKey}
        tags={tags}
        collections={collections}
        linkedFolders={linkedFolders}
        managedFolders={folders}
        smartCollections={smartCollections}
        activeCollectionId={activeCollectionId}
        assets={visibleAssets}
        menuSkipScope={menuSkipScope}
        onCloseWorkspaceTab={(tabId) => {
          const dirtyFilter = getDirtyFilterForClosingTab(tabId);
          void (dirtyFilter
            ? confirmLeaveDirtyPluginView(dirtyFilter)
            : Promise.resolve(true)
          ).then((ok) => {
            if (ok) void closeWorkspaceTab(tabId);
          });
        }}
        onCloseOtherWorkspaceTabs={(tabId) => {
          const keptTab = workspaceTabsState.tabs.find((tItem) => tItem.id === tabId);
          const keptSidebarViewId = keptTab?.location.kind === "plugin-sidebar" ? keptTab.location.viewId : null;
          let dirtyFilter: { readonly assetId?: string; readonly contributionId?: string } | undefined;
          for (const closingTab of workspaceTabsState.tabs) {
            if (closingTab.id === tabId) continue;
            if (closingTab.location.kind === "preview" && findDirtyPluginView({ assetId: closingTab.location.assetId })) {
              dirtyFilter = { assetId: closingTab.location.assetId };
              break;
            }
            if (
              closingTab.location.kind === "plugin-sidebar" &&
              closingTab.location.viewId !== keptSidebarViewId &&
              findDirtyPluginView({ contributionId: closingTab.location.viewId })
            ) {
              dirtyFilter = { contributionId: closingTab.location.viewId };
              break;
            }
          }
          void (dirtyFilter
            ? confirmLeaveDirtyPluginView(dirtyFilter)
            : Promise.resolve(true)
          ).then((ok) => {
            if (ok) void closeOtherWorkspaceTabs(tabId);
          });
        }}
        onRevealWorkspaceTabEntity={(entity) => {
          setLeftOpen(true);
          setWorkspaceTabRevealTarget({
            ...entity,
            requestId: ++workspaceTabRevealRequestRef.current,
          });
        }}
        onCopyWorkspaceTabName={(name) => {
          void navigator.clipboard.writeText(name).then(
            () => setNotice(t("tabs.copyNameDone")),
            () => setError(t("tabs.copyNameFailed")),
          );
        }}
        onRenameSmartCollection={(id, name) => { cancelInlineFolderEdit(); openInlineSmartCollectionRename(id, name); }}
        onUpdateSmartCollection={(id) => { void updateSmartCollectionQuery(id); }}
        onDeleteSmartCollection={(id) => { void deleteSmartCollection(id); }}
        onRenameOrganization={(id, name) => {
          cancelInlineSmartCollectionEdit();
          openInlineCollectionRename(id, name);
        }}
        onCreateSubcollection={(parentId) => {
          cancelInlineSmartCollectionEdit();
          setShowCollectionInput(true);
          setCollectionInputValue("");
          setNewCollectionParentId(parentId);
        }}
        onEditCollectionDetails={(collectionId) => {
          const collection = collections.find((c) => c.collectionId === collectionId);
          if (collection)
            setCollectionEditor({
              collectionId: collection.collectionId,
              description: collection.description ?? "",
              coverAssetId: collection.coverAssetId ?? "",
            });
        }}
        onDeleteOrganization={(id, name) => {
          requestDeleteCollection(id, name);
        }}
        onCreateSubfolder={(folderId) => {
          setLeftOpen(true);
          cancelInlineSmartCollectionEdit();
          openInlineFolderCreate(isLibraryRootFolderId(folderId) ? null : folderId);
        }}
        onExpandFolderTree={(folderId) => {
          folderTreeActionsRef.current?.expandSubtree(folderId);
        }}
        onCollapseFolderTree={(folderId) => {
          folderTreeActionsRef.current?.collapseSubtree(folderId);
        }}
        onImportLinkedFolderInto={(folderId) => {
          // Serpent-316493: 导入链接文件夹 under the right-clicked folder (or at
          // the library root when the folder panel's blank area was clicked).
          void importFolderAsLinked(
            isLibraryRootFolderId(folderId) ? null : folderId,
          );
        }}
        onSetIgnore={({ locationKind, linkedFolderId, relativePath, pathKind, ignored, name }) => {
          void setIgnoreState({ locationKind, linkedFolderId, relativePath, pathKind, ignored, name });
        }}
        onRenameFolder={(folderId, currentName) => {
          cancelInlineSmartCollectionEdit();
          openInlineFolderRename(folderId, currentName);
        }}
        onOpenFolderInFileManager={(folderId) => {
          void handleOpenFolderInFileManager(folderId);
        }}
        onOpenFolderInNewTab={openFolderInNewTab}
        onOpenFolderInNewWindow={openFolderInNewWindow}
        onOpenCollectionInNewTab={openCollectionInNewTab}
        onOpenCollectionInNewWindow={openCollectionInNewWindow}
        onOpenSmartCollectionInNewTab={openSmartCollectionInNewTab}
        onOpenSmartCollectionInNewWindow={openSmartCollectionInNewWindow}
        onCopyFolderPath={(folderId) => {
          void handleCopyFolderPath(folderId);
        }}
        onCopyFolder={(folderId) => {
          void handleCopyFolder(folderId);
        }}
        onPasteIntoFolder={(folderId) => {
          // Serpent-316493 follow-up: the root sentinel means "the library
          // root", which paste/import APIs express as null.
          dispatchClipboardPaste(isLibraryRootFolderId(folderId) ? null : folderId);
        }}
        onImportIntoFolder={(kind, folderId) => {
          void importAssets(kind, isLibraryRootFolderId(folderId) ? null : folderId);
        }}
        onCloneFolder={(folderId) => {
          void cloneFolder(folderId);
        }}
        onMoveFolder={(folderIds) =>
          setMoveDialog({
            assetIds: [],
            folderIds: [...folderIds],
            targetFolderId: null,
            conflictStrategy: "keep-both",
          })
        }
        onOpenLinkedRules={(folder) => void openLinkedRules(folder)}
        onFindDuplicatesInFolder={(folderId, folderName) => {
          setFindDuplicatesTarget({ folderId, folderName });
        }}
        onTrashManagedFolder={(folderId, name) => {
          requestTrashManagedFolder(folderId, name);
        }}
        onDeleteFolderFromDisk={({ folderId, name, locationKind, linkedRelativePath }) => {
          if (locationKind === "managed") {
            openDiskDelete({ kind: "managed", folderId, name });
            return;
          }
          if (linkedRelativePath) {
            openDiskDelete({
              kind: "linked-child",
              folderId: linkedRevealFolderId(folderId, linkedRelativePath),
              linkedFolderId: folderId,
              relativePath: linkedRelativePath,
              name,
            });
          } else {
            openDiskDelete({
              kind: "linked-child",
              folderId,
              linkedFolderId: folderId,
              relativePath: "",
              name,
            });
          }
        }}
        onRemoveLinkedFolder={(folderId, name) => {
          void removeLinkedFolder(folderId, name);
        }}
        onConvertLinkedFolder={(folderId, name) => {
          setConvertLinkedDialog({
            folderId,
            name,
            targetFolderId: "",
          });
        }}
        onSetEntityAppearance={setEntityAppearance}
        onChooseFolderCover={chooseFolderCover}
        onChooseFolderCoverFromLibrary={openFolderCoverLibraryPicker}
        onClearFolderCover={clearFolderCover}
        customFolderCoverIds={folderCustomCoverIds}
        onUseAssetAsFolderCover={useAssetAsFolderCover}
        onSetAssetCustomCoverFromLibrary={(asset) => setCustomCoverPickerAssetId(asset.assetId)}
        onSetAssetCustomCoverFromFile={setAssetCustomCoverFromFile}
        onClearAssetCustomCover={clearAssetCustomCover}
        onBatchAssignTag={(tagId, assetIds) => {
          void batchAssignTagToSelection(tagId, assetIds);
        }}
        onBatchAssignTagNames={(names, assetIds) => {
          void batchAssignTagNamesToSelection(names, assetIds);
        }}
        onBatchRemoveTag={(tagId, assetIds) => {
          void batchRemoveTagFromSelection(tagId, assetIds);
        }}
        onBatchAddToCollection={(collectionId, assetIds) => {
          void batchAddSelectionToCollection(collectionId, assetIds);
        }}
        onBatchRemoveFromCollection={(collectionId, assetIds) => {
          void batchRemoveSelectionFromCollection(collectionId, assetIds);
        }}
        onMoveToFolder={(assetIds, folderIds) =>
          setMoveDialog({
            assetIds: [...assetIds],
            folderIds: [...(folderIds ?? [])],
            targetFolderId: null,
            conflictStrategy: "keep-both",
          })
        }
        onTrash={(assetIds, folderIds) => {
          void trashMixedSelection(assetIds, folderIds ?? []);
        }}
        onDeleteFromDisk={(assetIds, folderIds) => {
          requestSelectionDiskDelete(assetIds, folderIds ?? []);
        }}
        onRestore={(assetIds) => {
          void requestRestoreTrashedAssets(assetIds);
        }}
        onPermanentDelete={(assetIds) => {
          void deletePermanentFromTrash(assetIds);
        }}
        onRelink={(assetId) => { void relinkMissingAsset(assetId); }}
        onAnalyze={(assetId, batchIds) => {
          void handleAnalyzeClick(assetId, batchIds);
        }}
        onAddOnlineLink={(folderId) => openOnlineLinkDialog(folderId)}
        onCreateTextAsset={(folderId, format) => {
          void createTextAssetQuick(folderId, format);
        }}
        onOpenOnlineOriginalUrl={(assetId) => void handleOpenOnlineOriginalUrl(assetId)}
        onRefreshOnlineAsset={(assetId) => void handleRefreshOnlineAsset(assetId)}
        onClearAiContent={(assetIds) => { void handleClearAiContent(assetIds); }}
        canAnalyze={
          aiAnalysisEnabled && aiAnalyzeConnectionReady(effectiveLibraryAiHasKey, aiConnectionState) && !aiAnalyzing
        }
        aiDisconnected={aiAnalyzeShowsDisconnectGlyph(
          effectiveLibraryAiHasKey,
          aiConnectionState,
        )}
        onCopyToLinked={(folder, assetIds) => { void copyManagedSelectionToLinked(folder, assetIds); }}
        onClearSelection={clearAssetSelection}
        onOpenExternal={(assetId) => { void handleOpenExternal(assetId); }}
        onViewAsset={(assetId) => {
          const asset = visibleAssets.find((item) => item.assetId === assetId);
          if (asset) openAssetPreview(asset);
        }}
        onSetAssetColorSpace={(assetId, colorSpace) => {
          void persistAssetColorSpace(assetId, colorSpace);
        }}
        onCreateImageSequence={(assetIds) => {
          void openCreateImageSequenceDialog(assetIds);
        }}
        onSetImageSequenceFps={(sequenceId, frameCount, fps) => {
          setImageSequenceDialog({
            assetIds: [],
            mode: "update",
            sequenceId,
            frameCount,
            fps,
            submitting: false,
            error: null,
          });
        }}
        onDissolveImageSequence={(sequenceId) => {
          void dissolveSelectedImageSequence(sequenceId);
        }}
        onSetAssetsSpriteSheet={(assetIds, enable) => {
          void handleSetAssetsSpriteSheet(assetIds, enable);
        }}
        onDissolveImageSequences={(sequenceIds) => {
          void dissolveSelectedImageSequences(sequenceIds);
        }}
        onRevealInFolder={(assetId) => { void handleRevealInFolder(assetId); }}
        onShowInLibraryFolder={(assetId) => {
          void showAssetInContainingFolder(assetId);
        }}
        semanticSearchEnabled={embeddingBound}
        embeddingSelectionId={embeddingSelectionId}
        embeddingAdapter={embeddingService?.adapter ?? null}
        embeddingModalities={embeddingService?.modalities ?? null}
        onFindSimilar={(assetId) => {
          void runFindSimilar(assetId);
        }}
        onCopyFilePath={(assetId) => { void handleCopyFilePath(assetId); }}
        onCutAssetFiles={(assetIds, folderIds) => { void handleCopyAssetFiles(assetIds, "cut", folderIds); }}
        onCutFolders={(folderIds) => { void handleCopyAssetFiles([], "cut", folderIds); }}
        onCopyAssetFiles={(assetIds) => {
          void handleCopyAssetFiles(assetIds);
        }}
        pasteTargetFolderId={browsePasteDestination}
        onRenameAssetFile={(assetId) => { openAssetRename(assetId); }}
        onRemoveFromCurrentCollection={(assetId) => {
          if (activeCollectionId) void removeAssetFromCollection(assetId, activeCollectionId);
        }}
        onRemoveFromCollection={(assetId, collectionId) => { void removeAssetFromCollection(assetId, collectionId); }}
        onAssignTag={(assetId, tagId) => { void assignAssetToTag(assetId, tagId); }}
        onAddToCollection={(assetId, collectionId) => { void addAssetToCollection(assetId, collectionId); }}
        onLoadCollectionMemberships={loadCollectionMemberships}
        trashedAssetCount={trashedAssetCount}
        trashedFolderCount={trashedFolders.length}
        onRestoreTrashedFolder={(tombstoneId, name) => {
          void restoreTrashedManagedFolder(tombstoneId, name);
        }}
        onEmptyTrash={() => {
          void emptyTrash();
        }}
        sidePanelsOpen={leftOpen || rightOpen}
        onToggleSidePanels={() => {
          const next = !(leftOpen || rightOpen);
          setLeftOpen(next);
          setRightOpen(next);
        }}
      />
      {/* REQ-SHELL-007 pane resize handles (only active when pane is expanded;
          collapsed panes expand via toolbar toggle/shortcut so window-edge resize
          drags never trigger a hidden sidebar accidentally). */}
      {leftOpen ? (
        <div
          aria-label={t("shell.resizeNav")}
          aria-orientation="vertical"
          className={`panel-resizer panel-resizer-nav${panelResizing === "nav" ? " is-active" : ""}`}
          onDoubleClick={() => {
            capturePanelResizeAnchor(false);
            resetPanelWidth("nav");
          }}
          onPointerDown={(event) => {
            event.preventDefault();
            capturePanelResizeAnchor();
            beginPanelResize("nav", event.clientX);
          }}
          onMouseDown={() => capturePanelResizeAnchor()}
          role="separator"
          style={{ left: navPanelWidth - 3 }}
        />
      ) : null}
      {rightOpen ? (
        <div
          aria-label={t("shell.resizeInspector")}
          aria-orientation="vertical"
          className={`panel-resizer panel-resizer-inspector${panelResizing === "inspector" ? " is-active" : ""}`}
          onDoubleClick={() => {
            capturePanelResizeAnchor(false);
            resetPanelWidth("inspector");
          }}
          onPointerDown={(event) => {
            event.preventDefault();
            capturePanelResizeAnchor();
            beginPanelResize("inspector", event.clientX);
          }}
          onMouseDown={() => capturePanelResizeAnchor()}
          role="separator"
          style={{ right: inspectorPanelWidth - 3 }}
        />
      ) : null}
      <CrossWindowAssetDragOverlay badge={dropActionBadge} />
      <UnsavedWindowCloseDialog
        onDiscardAndClose={confirmDiscardAndCloseWindow}
        onKeepEditing={dismissUnsavedWindowClosePrompt}
        open={unsavedWindowClosePromptOpen}
        summary={unsavedWindowDirtySummary}
      />
    </main>
    <LocalConfirmationHost blocked={criticalConfirmation.request !== null} scopeKey={library?.libraryId} />
    </>
  );
}

export function App() {
  return (
    <ContextMenuProvider>
      <AppInner />
    </ContextMenuProvider>
  );
}

function organizationNoun(kind: OrganizationKind, locale: AppLocale) {
  return translateForLocale(
    locale,
    kind === "collection"
      ? "dialog.rename.nounCollection"
      : "dialog.rename.nounSmartCollection",
  );
}
export function aiSearchPlanToDefinition(plan: AiSearchPlan): SearchDefinition {
  const positiveTerms = [...new Set([...plan.keywords, ...plan.synonyms])];
  const clauses: SearchQuery["clauses"] = [];
  if (positiveTerms.length > 0)
    clauses.push({ field: null, values: positiveTerms, exclude: false });
  // LibraryService executes exclude-only clauses through a parameterized
  // NOT-IN subquery, so a model exclusion is never silently discarded.
  if (plan.exclusions.length > 0) {
    clauses.push({
      field: null,
      values: [...new Set(plan.exclusions)],
      exclude: true,
    });
  }
  return {
    ...(clauses.length > 0 ? { search: { clauses } } : {}),
    ...(plan.filters.length > 0 ? { filters: plan.filters } : {}),
    ...(plan.sort ? { sort: plan.sort } : {}),
  };
}
function formatDate(value: string, locale: AppLocale, unknownLabel: string) {
  return formatShortDate(value, locale, unknownLabel);
}
export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function parseNumericRange(
  minInput: string,
  maxInput: string,
  scale = 1,
  integer = true,
): { min?: number; max?: number } | null {
  const minValue =
    minInput.trim() === "" ? undefined : Number(minInput) * scale;
  const maxValue =
    maxInput.trim() === "" ? undefined : Number(maxInput) * scale;
  if (minValue === undefined && maxValue === undefined) return null;
  if (
    (minValue !== undefined && (!Number.isFinite(minValue) || minValue < 0)) ||
    (maxValue !== undefined && (!Number.isFinite(maxValue) || maxValue < 0)) ||
    (minValue !== undefined && maxValue !== undefined && minValue > maxValue)
  ) {
    return null;
  }
  return {
    ...(minValue !== undefined
      ? { min: integer ? Math.round(minValue) : minValue }
      : {}),
    ...(maxValue !== undefined
      ? { max: integer ? Math.round(maxValue) : maxValue }
      : {}),
  };
}
function highlightSnippet(value: string): ReactNode {
  const segments = value.split(/(<\/?b>)/i);
  let highlighted = false;
  return segments.map((segment, index) => {
    if (/^<b>$/i.test(segment)) {
      highlighted = true;
      return null;
    }
    if (/^<\/b>$/i.test(segment)) {
      highlighted = false;
      return null;
    }
    return highlighted ? (
      <mark key={index}>{segment}</mark>
    ) : (
      <span key={index}>{segment}</span>
    );
  });
}
type OrganizationOperation = "create" | "rename" | "delete" | "removeAsset";

function organizationAction(
  kind: OrganizationKind,
  operation: OrganizationOperation,
  locale: AppLocale,
) {
  const noun = organizationNoun(kind, locale);
  switch (operation) {
    case "create":
      return translateForLocale(locale, "toast.orgCreate", { noun });
    case "rename":
      return translateForLocale(locale, "toast.orgRename", { noun });
    case "delete":
      return translateForLocale(locale, "toast.orgDelete", { noun });
    case "removeAsset":
      return translateForLocale(locale, "toast.orgRemoveAsset");
  }
}

function toOrganizationMessage(
  error: unknown,
  kind: OrganizationKind,
  operation: OrganizationOperation,
  locale: AppLocale,
) {
  const noun = organizationNoun(kind, locale);
  const action = organizationAction(kind, operation, locale);
  if (error instanceof LibraryOperationError) {
    const reason = error.reason
      ? translateForLocale(locale, `error.reason.${error.reason}`)
      : undefined;
    const detail = (() => {
      switch (error.code) {
        case "INVALID_FOLDER_NAME":
          return translateForLocale(locale, "toast.nameEmpty", { noun });
        case "FOLDER_ALREADY_EXISTS":
          return translateForLocale(locale, "toast.nameConflict", { noun });
        case "FOLDER_NOT_FOUND":
          return translateForLocale(locale, "toast.targetGone", { noun });
        case "ASSET_NOT_FOUND":
          return translateForLocale(locale, "toast.assetGone");
        default: {
          if (reason) return reason;
          const codeKey = `error.code.${error.code}`;
          const codeMsg = translateForLocale(locale, codeKey);
          return codeMsg !== codeKey
            ? codeMsg
            : translateForLocale(locale, "toast.opFailedSeeLog");
        }
      }
    })();
    const message = translateForLocale(locale, "toast.opFailedReason", {
      action,
      detail,
    });
    return reason && detail !== reason ? `${message} ${reason}` : message;
  }
  const detail =
    error instanceof Error && error.message
      ? error.message
      : translateForLocale(locale, "toast.unknownError");
  return translateForLocale(locale, "toast.opFailedReason", { action, detail });
}
