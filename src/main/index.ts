import path from "node:path";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  type Dirent,
} from "node:fs";

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  net,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  nativeImage,
  utilityProcess,
  webContents,
} from "electron";
import type { MessageBoxOptions, NativeImage, WebContents } from "electron";

import {
  installApplicationMenu,
  setApplicationMenuCommandChecked,
  setApplicationMenuCommandEnabled,
  setApplicationMenuCommandLabel,
} from "./application-menu";
import { applyDevAppIcon, appIconImage } from "./app-icon";
import { mcpFullAccessConfirmationCopy } from "./mcp-full-access-confirmation-copy";
import { ArtifactPathCache } from "./artifact-path-cache";
import { createWindowsInstallerCleanupInvocation } from "./windows-installer-cleanup";
import { SourcePathCache, type SourcePathResolution } from "./source-path-cache";
import {
  NativeAssetDragCache,
  startNativeAssetDrag,
} from "./native-asset-drag";
import { NativeAssetDragPrimeScheduler } from "./native-asset-drag-prime";
import {
  clearViewerVideoShortcutCapture,
  isViewerVideoShortcutContentsActive,
  setViewerVideoShortcutCaptureActive,
  viewerShortcutScopeForContents,
} from "./viewer-video-shortcut-capture";
import { forwardViewerVideoShortcut } from "./viewer-video-shortcut-forward";
import { forwardBrowseShortcut } from "./browse-shortcut-forward";
import {
  forwardApplicationShortcutToWindow,
  isWindowsApplicationShortcut,
  matchWindowsApplicationShortcut,
  setWindowsApplicationShortcutAcceleratorsEnabled,
  setWindowsBrowseShortcutAcceleratorsEnabled,
} from "./viewer-video-shortcut-menu";
import { matchBrowseKeyboardShortcut } from "../shared/browse-keyboard-shortcuts";
import { artifactProtocolMimeForExtension } from "../shared/media-formats";
import {
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH,
} from "../shared/window-edge-resize";
import {
  selectImportSources as selectImportSourcesDialog,
  selectLibraryDirectory,
  selectOpenFile,
  selectSavePath,
  selectOpenDirectory,
  selectPluginPackage,
  type NativeDialogHost,
} from "./native-dialogs";
import { executeLibraryMainCommand } from "./commands/library";
import { tryHandleLibraryOwnedRequest, tryBuildOpenRecentCommand } from "./library-request/library";
import {
  tryBuildIngestionCommand,
  maybeProbeImportSequences,
  tryHandleIngestionOwnedRequest,
  applyImportWorkerResult,
} from "./library-request/ingestion";
import {
  tryHandleSyncOwnedRequest,
  applySyncWorkerBindings,
  bindingNeedsRunAfterManual,
  runSyncProbeWithRetry,
  type SyncServerRecord,
  type SyncBindingRecord,
} from "./library-request/sync";
import { tryHandleAiOwnedRequest } from "./library-request/ai";
import { resolveEffectiveAiConfigForLibrary } from "./ai-library-resolution";
import {
  DEFAULT_LIBRARY_AI_SETTINGS,
  normalizeLibraryAiSettings,
  type LibraryAiModelConfig,
  type LibraryAiRulesConfig,
  type LibraryAiSettings,
} from "../shared/ai-library-settings";
import {
  recoverAiProfileTransaction as recoverAiProfileTransactionFromJournal,
  commitAiProfileTransaction as commitAiProfileTransactionToJournal,
  type AiProfileCredentialMutation,
  type AiProfileTransactionIo,
} from "./ai-profile-transaction";
import {
  runAiProfileMigrationStartup,
} from "./ai-profile-legacy-config";
import {
  activateAiProfile,
  AiProfileStorageError,
  captureAiConnectionSnapshot,
  createAiProfileId,
  deleteAiProfile,
  emptyAiProfileCatalog,
  AiProfileValidationError,
  isAiProfileId,
  legacyAiConnectionProfile,
  migrateAiProfileStorage,
  parseAiProfileCatalog,
  resolveAiCredential,
  saveAiConnectionProfile as saveAiProfileInCatalog,
  summarizeAiProfiles,
  type AiConnectionProfileDraft,
  type AiProfileCatalog,
} from "./ai-profile-store";
import type { AssetSummary } from "../shared/asset-types";
import { readAtomicJsonFile, writeAtomicJsonFile } from "./atomic-json-file";
import { quarantineUnreadableUserFile, readUserJsonFile } from "./unreadable-user-file";
import { tryHandleEmbeddingModelRequest } from "./library-request/embedding-models";
import { EmbeddingTestIndex } from "./embedding-test-index";
import { EmbeddingHttpIndex } from "./embedding-http-index";
import {
  inspectManagedEmbeddingInstall,
  resolveInstalledEmbeddingLayout,
} from "./embedding-install";
import {
  parseEmbeddingBindings,
  type EmbeddingLibraryBinding,
} from "./embedding-library-binding";
import {
  parseEmbeddingServiceCatalog,
  type EmbeddingServiceCatalog,
} from "./embedding-service-registry";
import type { EmbeddingModelCatalog } from "./embedding-model-catalog";
import { parseEmbeddingModelCatalog } from "./embedding-model-catalog";
import { resolveEffectiveEmbeddingSelection } from "../shared/embedding/library-binding";
import { tryHandlePreviewOwnedRequest } from "./library-request/preview";
import { tryHandleMediaShellWorkerResult } from "./library-request/media-shell";
import { maybePrimeNativeDrag } from "./library-request/native-drag";
import { toRendererResult } from "./library-request/renderer-result";
import { tryHandleRelinkOwnedRequest, maybeRememberRelinkPreview } from "./library-request/relink";
import {
  prepareLibraryLifecycle,
  applyLibraryWorkerSideEffects,
  applyExternalLibrarySourceCleanup,
  mapBillfishInspectedDisplayName,
  applyLibraryRendererLifecycle,
  tryHandleRecoveryReport,
  maybeBeginLibraryDeleteFromDisk,
  applyLibraryReplacementAfterWorker,
  maybeDelayE2eTrash,
  externalSourceRootFromCommand,
} from "./library-request/lifecycle";
import { executeFolderMainCommand } from "./commands/folders";
import { executeAssetIngestionMainCommand } from "./commands/asset-ingestion";
import { executeLinkedFolderMainCommand } from "./commands/linked-folders";
import { executeIgnoreMainCommand } from "./commands/ignore";
import { executeTagMainCommand } from "./commands/tags";
import { executeCollectionMainCommand } from "./commands/collections";
import { executeAssetQueryMainCommand } from "./commands/asset-query";
import { executeBrowseSessionMainCommand } from "./commands/browse-session";
import { executeSmartCollectionMainCommand } from "./commands/smart-collections";
import { executeAssetMutationMainCommand } from "./commands/asset-mutations";
import { executeLibraryTransferMainCommand } from "./commands/library-transfer";
import { executeAiMainCommand } from "./commands/ai";
import { executeMediaJobMainCommand } from "./commands/media-jobs";
import { executeSyncMainCommand } from "./commands/sync";
import { executeMediaPathMainCommand } from "./commands/media-paths";
import {
  ExternalLibraryArchiveError,
  materializeExternalLibrarySource,
  sweepOrphanExternalLibraryStaging,
  type MaterializedExternalLibrarySource,
} from "./external-library-archive";
import {
  mapSystemLocaleToAppLocale,
  tryParseAppLocaleSync,
  type AppLocale,
} from "../shared/native-dialog-i18n";
import {
  createAppUpdateService,
  reapWindowsInstallerStaging,
  type AppUpdateFetch,
  type AppUpdateService,
} from './app-update-service';
import type {
  AppUpdateCheckResult,
  AppUpdateInstallResult,
} from '../shared/app-update';
import {
  applyStartupLoginItem,
  readStartupPreferences,
  startupPreferencesSnapshot as createStartupPreferencesSnapshot,
  startupPreferencesFilePath,
  writeStartupPreferences,
} from './startup-preferences-store';
import {
  NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_GET_CHANNEL,
  NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_SAVE_PROXY_CHANNEL,
  NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL,
  NETWORK_SETTINGS_TEST_PROXY_CHANNEL,
  NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL,
  NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL,
  NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL,
} from '../shared/protocol/channels';
import { OnlineEmbedHostServer } from './online-embed-host';
import { extractOnlineLinkFromClipboard } from '../shared/online-assets';
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  saveNetworkProxyInputSchema,
  testNetworkProxyInputSchema,
} from '../shared/network-settings';
import {
  networkSettingsFilePath,
  NetworkSettingsStore,
} from './network-settings-store';
import { NetworkService } from './network-service';
import { OnlineMediaService } from './online-media-service';
import { validateOnlineHttpUrl, isUnusableOnlinePageTitle } from '../shared/online-assets';
import {
  shouldHandleSecondaryLaunch,
  shouldShowMainWindowOnReady,
  type StartupPreferences,
  type StartupPreferencesSnapshot,
} from '../shared/startup-preferences';
import {
  readShortcutBindings,
  shortcutBindingsFilePath,
  writeShortcutBindings,
} from './shortcut-bindings-store';
import {
  parseShortcutBindings,
  parseShortcutChord,
  shortcutPlatformFromProcess,
  withPlatformBindings,
  type ShortcutOverride,
} from '../shared/shortcut-bindings';
import { findShortcutAction } from '../shared/shortcut-catalog';
import {
  findAllShortcutConflicts,
  validateShortcutBindings,
  validateShortcutChord,
} from '../shared/shortcut-resolution';
import type {
  ShortcutBindingsSetResult,
  ShortcutFileExportResult,
  ShortcutFileImportResult,
} from '../shared/shortcut-api';
import { resolveNativeDialogCopy } from '../shared/native-dialog-i18n';

import { popupEditContextMenu } from "./edit-context-menu";
import { assetClipboard, completeInternalClipboardMove, completeFileClipboardMove, pendingClipboardMoves, rememberClipboardMove, type FileClipboardSnapshot } from './asset-clipboard';
import {
  getLastWin32WrittenSnapshotIfUnchanged,
  readWin32ClipboardSequenceNumber,
} from './win32-file-clipboard';
import {
  createFileClipboardDeps,
  readFilePathsFromClipboard,
  readFileClipboard,
  writeFilePathsToClipboard,
} from "./file-clipboard";
import {
  createOpenWithDeps,
  openPathWithOtherApplication,
} from "./open-with";
import {
  bindWindowMaximizedEvents,
  registerWindowControls,
} from "./window-controls";
import { sendToLiveWebContents } from "./web-contents-send";
import {
  bindRendererKeyboardFocusLogger,
  ensureRendererKeyboardFocus,
} from "./renderer-keyboard-focus";
import {
  createWindowsTray,
  type WindowsTrayController,
} from "./windows-tray";
import {
  ASSET_CHANGE_CHANNEL,
  ASSET_NATIVE_DRAG_CHANNEL,
  ASSET_NATIVE_DRAG_READINESS_CHANNEL,
  ASSET_NATIVE_DRAG_PRIME_CHANNEL,
  EXTENSION_SAVE_COMPLETED_CHANNEL,
  THUMBNAIL_CHANNEL,
  ACTIVE_CONTEXT_CHANNEL,
  APP_LOCALE_CHANNEL,
  LIBRARY_LIFECYCLE_CHANNEL,
  LIBRARY_CHANGED_CHANNEL,
  LIBRARY_REQUEST_CHANNEL,
  PROGRESS_CHANNEL,
  AI_PROGRESS_CHANNEL,
  AI_COMPLETED_CHANNEL,
  AI_CLEARED_CHANNEL,
  OPEN_EXTERNAL_URL_CHANNEL,
  APP_UPDATE_CHECK_CHANNEL,
  APP_UPDATE_INSTALL_CHANNEL,
  APP_UPDATE_CANCEL_CHANNEL,
  APP_UPDATE_PROGRESS_CHANNEL,
  STARTUP_PREFERENCES_GET_CHANNEL,
  STARTUP_PREFERENCES_SET_CHANNEL,
  SHORTCUT_BINDINGS_EXPORT_CHANNEL,
  SHORTCUT_BINDINGS_GET_CHANNEL,
  SHORTCUT_BINDINGS_IMPORT_CHANNEL,
  SHORTCUT_BINDINGS_SET_CHANNEL,
  REVEAL_APP_LOG_CHANNEL,
  READ_APP_LOG_CHANNEL,
  SHOW_EDIT_CONTEXT_MENU_CHANNEL,
  SHELL_NOTIFY_CHANNEL,
  SHELL_OPEN_PLUGIN_VIEW_CHANNEL,
  SHELL_REVEAL_ASSET_CHANNEL,
  COMMAND_COMPLETED_CHANNEL,
  APPLICATION_MENU_ITEM_STATE_CHANNEL,
  LINKED_MISSING_VISIBILITY_CHANNEL,
  SHELL_SWIPE_CHANNEL,
  WINDOW_FOCUS_CHANNEL,
  NATIVE_EDIT_COPY_CHANNEL,
  NATIVE_EDIT_COMMAND_CHANNEL,
  CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL,
  CLIPBOARD_WRITE_TEXT_CHANNEL,
  PLUGIN_MANAGER_CHANNEL,
  PLUGIN_INSTALL_PROGRESS_CHANNEL,
  EMBEDDING_INSTALL_PROGRESS_CHANNEL,
  PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL,
  PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL,
  VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL,
  VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL,
  VIEWER_ESCAPE_REQUEST_CHANNEL,
  BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL,
  APPLICATION_SHORTCUTS_ENABLED_CHANNEL,
  DESKTOP_STATE_SYNC_CHANNEL,
  APPLICATION_MENU_COMMAND_CHANNEL,
  OFFSCREEN_THUMBNAIL_FRAME_CHANNEL,
  MCP_SETTINGS_REQUEST_CHANNEL,
  MCP_SETTINGS_EVENT_CHANNEL,
} from "../shared/protocol/channels";
import {
  createAutomationCommandGateway,
  type AutomationCommandGateway,
} from '../automation/command-gateway';
import { createDesktopUserStateStore } from './desktop-user-state-store';
import {
  PLUGIN_UI_DIALOG_PATCH_CHANNEL,
  PLUGIN_UI_DIALOG_REQUEST_CHANNEL,
  PLUGIN_UI_DIALOG_RESULT_CHANNEL,
  PLUGIN_UI_WIDGET_EVENT_CHANNEL,
  pluginUiDialogResultPayloadSchema,
  pluginUiWidgetEventPayloadSchema,
} from '../shared/plugin-ui-dialog-bridge';
import { resolveHostMediaBinaries } from './media-binary-env';
import { PluginHostCommandError } from '../shared/plugin-host-command-error';
import {
  APP_ASSET_HOST,
  createAppAssetResponse,
} from './app-assets';
import { AutomationLibraryWorkerAdapter } from './automation-worker-adapter';
import {
  createDesktopAutomationFilePlanApprovalHandler,
  type DesktopAutomationFilePlanSummary,
} from './automation-file-plan-approval';
import {
  AutomationExecutionJournal,
  AutomationLibraryContextError,
  createJsonFileAutomationExecutionStore,
  projectAutomationExecutionStatus,
} from './automation-execution-journal';
import { createJsonFileAutomationIdempotencyStore } from './automation-idempotency-store';
import { EmbeddedMcpServer, EmbeddedMcpServerError } from './embedded-mcp-server';
import { McpCredentialStoreError } from './mcp-client-credentials';
import { McpPermissionBroker } from './mcp-permission-broker';
import { McpPermissionPolicyStore } from './mcp-permission-policy-store';
import { McpOperationChallengeStore } from './mcp-operation-challenge';
import { CriticalConfirmationWindowManager } from './critical-confirmation-window';
import { RendererCriticalConfirmationBroker } from './critical-confirmation-prompt';
import {
  criticalConfirmationInitialFocusForOperation,
  criticalDiskDeleteConfirmLabel,
} from '../shared/critical-confirmation';
import {
  mcpSettingsRequestSchema,
  mcpSettingsResponseSchema,
  mcpSettingsSnapshotSchema,
  type McpSettingsRequest,
} from '../shared/mcp';
import { registerAutomationScriptIpc } from './automation-script-ipc';
import { AutomationScriptFileService } from './automation-script-file-service';
import {
  createJsonFileAutomationRecentScriptsStore,
  type AutomationRecentScriptsStore,
} from './automation-recent-scripts-store';
import { RendererMcpScriptApprovalBroker } from './mcp-script-approval-prompt';
import { createMainMcpScriptRunner } from './mcp-script-runner';
import { ScriptRuntimeSupervisor } from './script-runtime-supervisor';
import { PluginRuntimeSupervisor, type PluginRuntimeHostCommandHandler, type PluginRuntimeInputCaptureStartHandler, type PluginRuntimeJobControlHandler, type PluginRuntimeJobEnqueueHandler, type PluginRuntimeJobProgressHandler, type PluginRuntimeStorageHandler } from './plugin-runtime-supervisor';
import { normalizeAutomationAssetSearchInput } from './normalize-automation-asset-search-input';
import { PluginTrustedRuntimeSupervisor } from './plugin-trusted-runtime-supervisor';
import { PluginInputCaptureBroker } from '../shared/plugin-input-capture';
import {
  parsePluginInputCapturePublishPayload,
  parsePluginInputCaptureSystemModalPayload,
  type PluginInputCaptureSessionsPayload,
} from '../shared/plugin-input-capture-renderer';
import { PluginActivationCoordinator } from './plugin-activation-coordinator';
import { PluginJobScheduler } from './plugin-job-scheduler';
import { PluginProviderScheduler } from './plugin-provider-scheduler';
import { pluginTargetLibraryIdSchema } from '../plugins/plugin-commands';
import {
  PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
  pluginHostCommandRequiresBoundLibrary,
  resolvePluginHostCommandLibraryId,
} from '../plugins/plugin-host-command-target';
import { PluginStorageStore, PluginStorageStoreError } from './plugin-storage-store';
import { PluginSettingsStore } from './plugin-settings-store';
import { PluginMcpExposureStore } from './plugin-mcp-exposure-store';
import { PluginMcpToolProvider } from './plugin-mcp-tool-provider';
import { automationCapabilitiesFromPluginPermissions } from '../plugins/plugin-permission-capabilities';
import { createContributionRegistry } from '../plugins/plugin-contributions';
import { createPluginProviderRegistry } from '../plugins/plugin-providers';
import { pluginJobOwnerCanRetry, pluginJobOwnerMatches } from '../plugins/plugin-jobs';
import { loadOrCreatePluginDeviceId } from './plugin-device-identity';
import { createPluginPackageRequestHandler } from './plugin-package-ipc';
import { PluginCrashAttributionStore } from './plugin-crash-attribution-store';
import { PluginPackageManager } from './plugin-package-manager';
import {
  resolveBundledPluginsDirectory,
  seedBundledPlugins,
} from './bundled-plugins';
import { PluginCommunityCatalogStore } from './plugin-community-catalog-store';
import { PLUGIN_COMMUNITY_MEDIA_HOST } from '../plugins/plugin-community-readme';
import { PLUGIN_API_VERSION } from '../plugins/plugin-manifest';
import {
  createPluginDomainEvent,
  validatePluginCauseChain,
} from '../plugins/plugin-domain-events';
import type { AutomationExecutionContext } from '../automation/command-gateway';
import {
  AUTOMATION_API_VERSION,
  type AutomationCommandId,
  type AutomationSource,
} from '../automation/command-registry';
import {
  attachLinuxRoundedCorners,
  linuxRoundedWindowOptions,
  shouldUseLinuxRoundedCorners,
} from "./linux-window-corners";
import {
  shouldHideApplicationMenuBar,
  shouldUseFramelessTitleBar,
} from "../shared/window-controls";
import { matchViewerVideoLetterShortcut, viewerShortcutRepeatForward } from "../shared/viewer-video-shortcuts";
import {
  resolveOpenExternalUrlTarget,
  type OpenExternalUrlResult,
  type RevealAppLogResult,
} from "../shared/external-url";
import { parseReadAppLogRequest, type ReadAppLogResult } from "../shared/app-log";
import type { ShowEditContextMenuResult } from "../shared/edit-context-menu";
import {
  createPublicError,
  toPublicError,
} from "../shared/protocol/errors";
import {
  LibraryParentError,
} from "../worker/library-parent";
import {
  parseNativeAssetDragRequest,
  parseRendererRequest,
  tryParseActiveContext,
  type RendererRequest,
  type WorkerCommand,
} from "../shared/protocol/requests";
import {
  parseRendererLifecycleEvent,
  type RendererLifecycleEvent,
  type RendererResult,
  type WorkerResult,
  type AssetChangeEvent,
  parseAssetChangeEvent,
  type AssetImportedEvent,
  parseAssetImportedEvent,
  type LibraryChangedEvent,
  parseLibraryChangedEvent,
  type ExtensionSaveCompletedEvent,
  parseExtensionSaveCompletedEvent,
  type ProgressEvent,
  type AiProgressEvent,
  type AiAnalysisCompletedEvent,
  type AiContentClearedEvent,
  type ImageSequenceImportOffer,
  parseAiProgressEvent,
  parseAiAnalysisCompletedEvent,
  parseAiContentClearedEvent,
} from "../shared/protocol/responses";
import { LibraryWorkerClient, WorkerRequestTimeoutError } from "./worker-client";
import { performanceConsumerIdForWindow } from "../shared/performance-contract";
import { SyncAutoScheduler, type SyncBindingLike } from "./sync-auto-scheduler";
import { AppLogger } from "./app-logger";
import { loadRendererDevUrl } from "./dev-renderer-load";
import { chooseUniqueSessionLogPath, pruneSessionLogs } from "./session-log";
import {
  logRendererChildProcessGone,
  logRendererConsoleMessage,
  logRendererProcessGone,
  logRendererResponsive,
  logRendererUnresponsive,
} from "./renderer-diagnostics";
import { pickIsolatedWindowPlacement } from "./e2e-isolated-window";
import {
  clearActiveRecentLibrary,
  recentLibraryAutoOpenEnabled,
  readActiveLibraryPath,
  readRecentLibraryEntries,
  rememberRecentLibrary,
  removeRecentLibrary,
} from "./recent-libraries";
import {
  readPendingCleanupAsidePaths,
  writePendingCleanupAsidePaths,
} from "./pending-cleanup-store";
import { resolvePendingImportFrame } from "./pending-import-frame";
import { createFontSamplePage, resolveFontSampleRequest } from "./font-sample-page";
import {
  readExternalLibraryStagingRoots,
  writeExternalLibraryStagingRoots,
} from "./external-library-staging-store";
import { AiQueueScheduler } from "./ai-queue-scheduler";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
  type AiAnalysisSettings,
} from "../shared/ai-analysis-settings";
import {
  AI_ANALYSIS_QUEUE_BATCH_SIZE,
  DEFAULT_AI_ANALYSIS_CONCURRENCY,
} from "../shared/ai-concurrency";
import {
  DEFAULT_AI_ANALYSIS_IMAGE_EDGE_PX,
} from "../shared/ai-analysis-image";
import {
  DEFAULT_AI_RELIABILITY_SETTINGS,
  type AiReliabilitySettings,
} from "../shared/ai-reliability";
import {
  DEFAULT_AI_API_FORMAT,
  DEFAULT_AI_MODELS,
  type AiApiFormat,
} from "../shared/ai-endpoints";
import {
  normalizeAiAnalysisPreferences,
  type AiAnalysisPreferences,
} from "./ai-analysis-preferences";
import { createArtifactResponse } from "./artifact-response";
import { PreviewCache } from "./preview-cache";
import {
  bindLibraryMediaReadSignal,
  beginLibraryDeleteMediaFence,
  endLibraryDeleteMediaFence,
  isLibraryMediaReadBlocked,
  unblockLibraryMediaReads,
} from "./library-media-reads";
import {
  createOffscreenThumbnailRenderer,
  packagedRendererOutDir,
  resolveOffscreenPageUrl,
  type OffscreenThumbnailRenderer,
} from "./offscreen-thumbnail-renderer";
import { renderDocumentThumbnail } from "./document-thumbnail-renderer";
import {
  clearModelThumbnailSourceAuthorizations,
  registerModelThumbnailSourceAuthorizations,
  resolveModelThumbnailSourceAuthorization,
} from "./model-thumbnail-source-cache";
import {
  createExtensionServer,
  reapExtensionUploadStaging,
  type ExtensionServer,
  type SaveIntent,
  type SaveIntentDisposition,
  type SaveOnlineIntent,
  type SaveUploadDisposition,
  type SaveUploadRequest,
  type ListFoldersDisposition,
  extensionCollectionSummaries,
  type ListCollectionsDisposition,
} from "./extension-server";
import { mapWorkerSaveFailure } from "./extension-save-disposition";
import {
  SegmentedSourceValidationError,
  SegmentedMediaTransferManager,
  type SegmentedMediaCommitInput,
} from "./segmented-media-transfer";
import {
  readExtensionBrowseFolderIds,
  recordExtensionBrowseFolder,
} from "./extension-recent-browse-folders";
import { resolveExtensionSaveRouting } from "./extension-save-context";
import { RelinkPreviewStore } from "./relink-preview-store";
import {
  cleanupClipboardImage,
  cleanupStaleClipboardImages,
} from "./desktop-ingestion";
import { serpentProtocolSchemes } from "./serpent-protocol-privileges";
import {
  parsePluginLibraryMediaRequest,
  parsePluginUiAssetRequestFromNavigation,
  rewritePluginUiHtmlAssetUrls,
  pluginUiMimeType,
} from "./plugin-ui-assets";
import { resolveE2eRenderingPolicy } from "./e2e-rendering-policy";

// Headless E2E hosts may expose no hardware WebGL implementation. Opt those
// tests into Chromium's explicitly acknowledged software path; production
// keeps the platform's normal GPU selection and never silently downgrades it.
// SERPENT_SOFTWARE_GL=1 is the same explicit opt-in for users on GPU-less
// hosts (Linux VMs / remote desktops without a usable GL driver), so the 3D
// viewer and model thumbnails can render via SwiftShader. Off by default.
const e2eRenderingPolicy = resolveE2eRenderingPolicy(process.env, app.isPackaged);
if (e2eRenderingPolicy.nativeGpu && e2eRenderingPolicy.softwareGlEnabled) {
  throw new Error(
    "SERPENT_E2E_RENDERING_MODE=native-gpu cannot be combined with SwiftShader or SERPENT_SOFTWARE_GL.",
  );
}

if (
  (process.env.SERPENT_E2E === "1" &&
    process.env.SERPENT_E2E_ENABLE_SWIFTSHADER === "1") ||
  process.env.SERPENT_SOFTWARE_GL === "1"
) {
  app.commandLine.appendSwitch("enable-unsafe-swiftshader");
  app.commandLine.appendSwitch("use-angle", "swiftshader");
}

if (process.env.SERPENT_E2E === "1") {
  const explicitUserDataPath = process.env.SERPENT_E2E_USER_DATA_PATH;
  app.setPath(
    "userData",
    explicitUserDataPath && path.isAbsolute(explicitUserDataPath)
      ? explicitUserDataPath
      : path.join(tmpdir(), "serpent-e2e-user-data", String(process.pid)),
  );
  if (process.env.SERPENT_E2E_APP_UPDATE_FIXTURE === "1") {
    for (const [pathName, environmentName] of [
      ["downloads", "SERPENT_E2E_DOWNLOADS_PATH"],
      ["temp", "SERPENT_E2E_TEMP_PATH"],
    ] as const) {
      const configuredPath = process.env[environmentName];
      if (configuredPath && path.isAbsolute(configuredPath)) {
        mkdirSync(configuredPath, { recursive: true });
        app.setPath(pathName, configuredPath);
      }
    }
  }
}

// Dev multi-instance (Serpent-i6xg): isolate userData so SingletonLock / prefs
// do not collide. Prefer `npm run start:multi`. Do not open the same library
// for writes from two GUIs — SQLite write coordination is CLI/desktop lease
// territory (ADR-0021), not dual-GUI.
const allowMultiInstance = process.env.SERPENT_ALLOW_MULTI_INSTANCE === "1";
if (allowMultiInstance && process.env.SERPENT_E2E !== "1") {
  app.setPath(
    "userData",
    path.join(app.getPath("userData"), "dev-instances", `pid-${process.pid}`),
  );
}

// Before app.ready: stream privilege is required for seekable <video>/<audio>
// over serpent:// Range responses (Serpent-jh2).
protocol.registerSchemesAsPrivileged(serpentProtocolSchemes());

// Ordinary E2E（本地/CI）：虚拟化 runner 的 GPU 不可靠，禁用硬件加速
// 换取稳定渲染；native-gpu measurement mode keeps the platform default.
if (e2eRenderingPolicy.disableHardwareAcceleration) {
  app.disableHardwareAcceleration();
}

app.enableSandbox();

const hasSingleInstanceLock = allowMultiInstance
  ? true
  : app.requestSingleInstanceLock();

let mainWindow: BrowserWindow | undefined;
const viewerEscapeActiveContents = new Set<number>();
const viewerEscapeParentByGuestId = new Map<number, WebContents>();
const mainProcessSessionId = randomUUID();
/** Effective UI locale for native dialogs; synced from Renderer (Serpent-bwb). */
let appLocale: AppLocale = "en";
let workerClient: LibraryWorkerClient | undefined;
let networkService: NetworkService | undefined;
let onlineMediaService: OnlineMediaService | undefined;
let onlineEmbedHost: OnlineEmbedHostServer | undefined;
let embeddingTestIndex: EmbeddingTestIndex | undefined;

const ONLINE_WEB_PARTITION = 'persist:serpent-web';

const DISPATCH_EMBEDDED_ESCAPE_SCRIPT = `(() => {
  const target = document.activeElement instanceof Element
    ? document.activeElement
    : document;
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    code: "Escape",
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented || event.cancelBubble;
})()`;

function requestViewerEscape(contents: WebContents): void {
  if (contents.isDestroyed()) return;
  contents.send(VIEWER_ESCAPE_REQUEST_CHANNEL, {});
}

async function dispatchEscapeToEmbeddedFrame(
  source: WebContents,
  viewerContents: WebContents,
  includeMainFrame: boolean,
): Promise<void> {
  const frame = source.focusedFrame;
  if (!frame) {
    requestViewerEscape(viewerContents);
    return;
  }
  if (
    !includeMainFrame &&
    frame.frameTreeNodeId === source.mainFrame.frameTreeNodeId
  ) {
    return;
  }
  try {
    const consumed = await frame.executeJavaScript(
      DISPATCH_EMBEDDED_ESCAPE_SCRIPT,
    );
    if (consumed !== true) requestViewerEscape(viewerContents);
  } catch {
    requestViewerEscape(viewerContents);
  }
}
let onlineWebSessionConfigured = false;

function configureOnlineWebSession(): void {
  if (onlineWebSessionConfigured) return;
  onlineWebSessionConfigured = true;
  const webSession = session.fromPartition(ONLINE_WEB_PARTITION);
  const cleanUa = webSession
    .getUserAgent()
    .replace(/\s*Electron\/[^\s]+/gu, '')
    .replace(/\s*Serpent\/[^\s]+/gu, '')
    .trim();
  if (cleanUa) {
    webSession.setUserAgent(cleanUa);
  }
  // Ensure direct Bilibili media CDN playback in Renderer `<video>` includes a valid Referer.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.bilivideo.com/*', '*://*.bilivideo.cn/*', '*://*.hdslb.com/*'] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      const existingRef = headers.Referer ?? headers.referer;
      if (!existingRef || !existingRef.includes('bilibili.com')) {
        headers.Referer = 'https://www.bilibili.com/';
      }
      if (!headers.Origin && !headers.origin) {
        headers.Origin = 'https://www.bilibili.com';
      }
      if (cleanUa) {
        headers['User-Agent'] = cleanUa;
      }
      callback({ requestHeaders: headers });
    },
  );
}

function silenceOffscreenWebContents(win: BrowserWindow): void {
  try {
    win.webContents.setAudioMuted(true);
  } catch {
    // Ignore already destroyed webContents.
  }
}

async function captureOnlineWebpageOffscreenState(input: {
  url: string;
  width: number;
  height: number;
  captureScreenshot: boolean;
}): Promise<{
  png: Buffer | null;
  pageTitle?: string;
  ogTitle?: string;
  description?: string;
  coverUrl?: string;
}> {
  const safeUrl = validateOnlineHttpUrl(input.url);
  if (!safeUrl) return { png: null };
  let win: BrowserWindow | null = null;
  try {
    win = new BrowserWindow({
      useContentSize: true,
      width: input.width,
      height: input.height,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        partition: ONLINE_WEB_PARTITION,
      },
    });
    silenceOffscreenWebContents(win);
    win.webContents.on('did-start-loading', () => {
      if (win && !win.isDestroyed()) silenceOffscreenWebContents(win);
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, targetUrl) => {
      if (!validateOnlineHttpUrl(targetUrl)) event.preventDefault();
    });
    await Promise.race([
      win.loadURL(safeUrl),
      new Promise<void>((_resolve, reject) =>
        setTimeout(() => reject(new Error('Online screenshot load timeout.')), 8_000),
      ),
    ]).catch(() => undefined);
    if (win.isDestroyed()) return { png: null };
    silenceOffscreenWebContents(win);

    // Allow client-side SPAs & JS visitor gates (e.g. Douyin, Weibo, ArtStation) time to hydrate document.title.
    for (let step = 0; step < 7; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, step === 0 ? 600 : 300));
      if (win.isDestroyed()) return { png: null };
      const currentTitle = win.webContents.getTitle().trim();
      if (currentTitle && !isUnusableOnlinePageTitle(currentTitle) && step >= 1) {
        break;
      }
    }
    if (win.isDestroyed()) return { png: null };
    silenceOffscreenWebContents(win);

    // Silence any auto-playing media before capturing so offscreen windows never leak audio.
    const meta = await win.webContents
      .executeJavaScript(
        `(() => {
          try {
            document.querySelectorAll('video,audio').forEach((el) => {
              try { el.muted = true; el.pause(); } catch {}
            });
          } catch {}
          const pick = (sel) => document.querySelector(sel)?.getAttribute('content')?.trim() || undefined;
          return {
            pageTitle: (document.title || '').trim() || undefined,
            ogTitle: pick('meta[property="og:title"]') || pick('meta[name="twitter:title"]'),
            description: pick('meta[property="og:description"]') || pick('meta[name="description"]'),
            coverUrl: pick('meta[property="og:image"]') || pick('meta[property="og:image:secure_url"]') || pick('meta[name="twitter:image"]'),
          };
        })()`,
        true,
      )
      .catch(() => ({})) as {
        pageTitle?: string;
        ogTitle?: string;
        description?: string;
        coverUrl?: string;
      };

    let png: Buffer | null = null;
    if (input.captureScreenshot && !win.isDestroyed()) {
      const image = await win.webContents.capturePage();
      if (!image.isEmpty()) {
        const encoded = image.toPNG();
        if (encoded.byteLength > 0) png = encoded;
      }
    }

    return {
      png,
      ...(meta.pageTitle ? { pageTitle: meta.pageTitle } : {}),
      ...(meta.ogTitle ? { ogTitle: meta.ogTitle } : {}),
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.coverUrl ? { coverUrl: meta.coverUrl } : {}),
    };
  } catch {
    return { png: null };
  } finally {
    if (win && !win.isDestroyed()) {
      silenceOffscreenWebContents(win);
      win.destroy();
    }
  }
}

async function captureOnlineWebpageOffscreenScreenshot(input: {
  url: string;
  width: number;
  height: number;
}): Promise<Buffer | null> {
  const result = await captureOnlineWebpageOffscreenState({
    ...input,
    captureScreenshot: true,
  });
  return result.png;
}

async function captureOnlineWebpageOffscreenMetadata(input: {
  url: string;
}): Promise<{
  png?: Buffer | null;
  pageTitle?: string;
  ogTitle?: string;
  description?: string;
  coverUrl?: string;
} | null> {
  const result = await captureOnlineWebpageOffscreenState({
    url: input.url,
    width: 1280,
    height: 800,
    captureScreenshot: true,
  });
  if (!result.png && !result.pageTitle && !result.ogTitle && !result.description && !result.coverUrl) {
    return null;
  }
  return {
    ...(result.png ? { png: result.png } : {}),
    ...(result.pageTitle ? { pageTitle: result.pageTitle } : {}),
    ...(result.ogTitle ? { ogTitle: result.ogTitle } : {}),
    ...(result.description ? { description: result.description } : {}),
    ...(result.coverUrl ? { coverUrl: result.coverUrl } : {}),
  };
}

function ensureNetworkService(): NetworkService {
  if (networkService) return networkService;
  const store = new NetworkSettingsStore(
    networkSettingsFilePath(app.getPath("userData")),
    safeStorage,
  );
  networkService = new NetworkService({
    store,
    getSessions: () => [
      session.defaultSession,
      session.fromPartition(ONLINE_WEB_PARTITION),
    ],
    electronNetFetch: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init),
    onProxyChanged: (config) => {
      workerClient?.publishNetworkProxyConfig(config);
    },
    onError: (scope, error) => {
      logger?.error(scope, error);
    },
  });
  return networkService;
}

function ensureOnlineMediaService(): OnlineMediaService {
  if (onlineMediaService) return onlineMediaService;
  const netService = ensureNetworkService();
  onlineMediaService = new OnlineMediaService({
    fetchImpl: netService.fetch,
    rawFetchImpl: netService.rawFetch,
    directFetchImpl: netService.directFetch,
    isSystemProxyMode: () => netService.getRuntimeProxyConfig().mode === 'system',
    captureWebpageScreenshot: captureOnlineWebpageOffscreenScreenshot,
    captureWebpageMetadata: captureOnlineWebpageOffscreenMetadata,
    onError: (scope, error) => {
      logger?.error(scope, error);
    },
  });
  return onlineMediaService;
}
let embeddingHttpIndex: EmbeddingHttpIndex | undefined;

function embeddingIndex(): EmbeddingTestIndex {
  embeddingTestIndex ??= new EmbeddingTestIndex({
    configDirectories: [process.cwd(), app.getAppPath()],
    ...(process.platform === "win32"
      ? { koffiPath: createRequire(path.join(app.getAppPath(), "package.json")).resolve("koffi") }
      : {}),
    requestWorker: (command) => {
      if (!workerClient) return Promise.reject(new Error("Library Worker is unavailable."));
      return workerClient.request(command);
    },
    installedLayout: (modelId) => resolveInstalledEmbeddingLayout(
      inspectManagedEmbeddingInstall(app.getPath("userData")),
      modelId,
    ),
    resolveMediaBinaries: resolveHostMediaBinaries,
  });
  return embeddingTestIndex;
}

function embeddingHttp(): EmbeddingHttpIndex {
  embeddingHttpIndex ??= new EmbeddingHttpIndex({
    requestWorker: (command) => {
      if (!workerClient) return Promise.reject(new Error("Library Worker is unavailable."));
      return workerClient.request(command);
    },
    loadService: (id) => parseEmbeddingServiceCatalog(readEmbeddingServices()).services.find((service) => service.id === id) ?? null,
    readKey: readEmbeddingServiceKey,
    isLibraryEnabled: (libraryId, serviceId) => {
      const binding = readEmbeddingBindings()[libraryId];
      // Renderer selects the global default when the library inherits settings.
      // Main does not own that preference; an absent per-library binding must
      // therefore allow the already-routed service request.
      if (!binding) return true;
      const defaultModelId = parseEmbeddingModelCatalog(readEmbeddingModels()).defaultModelId ?? "";
      return resolveEffectiveEmbeddingSelection({
        globalEnabled: true,
        defaultModelId,
        libraryBinding: binding,
      }) === serviceId;
    },
  });
  return embeddingHttpIndex;
}
/** 自动同步调度器（Serpent-bfsb 后续），随 Worker 生命周期启停。 */
let syncAutoScheduler: SyncAutoScheduler | undefined;
const manualSyncRuns = new Map<string, {
  count: number;
  serverId: string;
  directoryName?: string;
  savedBindingDuringRun: boolean;
}>();
type ArtifactPathBatchWaiter = {
  artifactId: string;
  generation: number;
  resolve: (absolutePath: string) => void;
  reject: (error: Error) => void;
};
const artifactPathBatches = new Map<string, ArtifactPathBatchWaiter[]>();
const artifactPathCache = new ArtifactPathCache(4_096);

function clearArtifactPathCache(libraryId?: string): void {
  if (libraryId === undefined) {
    artifactPathCache.clear();
    return;
  }
  artifactPathCache.clearLibrary(libraryId);
}

function evictArtifactPathCache(libraryId: string): void {
  // An async path batch may have started before this asset change. Fence its
  // completion as well as evicting existing entries, or stale paths reappear.
  artifactPathCache.clearLibrary(libraryId);
}

function cancelArtifactPathBatches(libraryId: string): void {
  const prefix = `${libraryId}\u0000`;
  const error = new Error('Library closed before artifact path resolution completed.');
  for (const [key, waiters] of artifactPathBatches) {
    if (!key.startsWith(prefix)) continue;
    artifactPathBatches.delete(key);
    for (const waiter of waiters) waiter.reject(error);
  }
}

function resolveArtifactPathBatched(
  libraryId: string,
  artifactId: string,
  usage: "preview" | "proxy",
): Promise<string> {
  const generation = artifactPathCache.generation(libraryId);
  const cached = artifactPathCache.get(libraryId, artifactId, usage, generation);
  if (cached !== undefined) {
    // A lookup hit is also a use: keep hot viewport artifacts at the MRU end
    // of the bounded cache instead of evicting them after unrelated pages.
    return Promise.resolve(cached);
  }
  // Keep requests from different library generations in separate batches. A
  // reopen can happen while the 2ms coalescing window is still pending.
  const key = `${libraryId}\u0000${usage}\u0000${generation}`;
  return new Promise<string>((resolve, reject) => {
    const batch = artifactPathBatches.get(key) ?? [];
    batch.push({ artifactId, generation, resolve, reject });
    artifactPathBatches.set(key, batch);
    if (batch.length > 1) return;
    setTimeout(() => {
      const pending = artifactPathBatches.get(key) ?? [];
      artifactPathBatches.delete(key);
      const client = workerClient;
      if (!client) {
        const error = new Error("Library Worker is unavailable.");
        for (const waiter of pending) waiter.reject(error);
        return;
      }
      void (async () => {
        for (let index = 0; index < pending.length; index += 500) {
          const chunk = pending.slice(index, index + 500);
          const requestGeneration = chunk[0]?.generation ?? generation;
          try {
            const result = await client.request({
              type: "media.get-artifact-paths",
              libraryId,
              artifactIds: chunk.map((waiter) => waiter.artifactId),
              usage,
            });
            if (!result.ok || result.type !== "media.artifact-paths") {
              throw new Error("Artifact path batch lookup failed.");
            }
            const paths = new Map(
              result.entries.map((entry) => [entry.artifactId, entry.absolutePath]),
            );
            for (const waiter of chunk) {
              const absolutePath = paths.get(waiter.artifactId);
              if (
                absolutePath &&
                artifactPathCache.generation(libraryId) === requestGeneration
              ) {
                artifactPathCache.set(
                  libraryId,
                  waiter.artifactId,
                  usage,
                  absolutePath,
                  requestGeneration,
                );
                waiter.resolve(absolutePath);
              } else if (absolutePath) {
                waiter.reject(new Error("Artifact path resolution became stale."));
              } else {
                artifactPathCache.invalidateArtifact(libraryId, waiter.artifactId, usage);
                waiter.reject(new Error("Artifact was absent from path batch."));
              }
            }
          } catch (error) {
            const failure = error instanceof Error ? error : new Error(String(error));
            for (const waiter of chunk) waiter.reject(failure);
          }
        }
      })();
    }, 2);
  });
}
const nativeAssetDragCache = new NativeAssetDragCache();
const lastVisibleDragAssetIds = new Map<string, string[]>();
/**
 * Serpent-8ee170: every media completion enqueues here instead of issuing its
 * own Worker request, so a 2,000-job wave cannot become 2,000 background
 * requests competing with the queue that produced them.
 */
const nativeAssetDragPrimer = new NativeAssetDragPrimeScheduler({
  fetchEntries: async (libraryId, assetIds) => {
    if (!workerClient) return null;
    try {
      const result = await workerClient.request({
        type: "media.get-asset-drag-infos",
        libraryId,
        assetIds: [...assetIds],
      });
      return result.ok && result.type === "media.asset-drag-infos" ? result.entries : null;
    } catch (error) {
      logger?.info("main.native-asset-drag-cache", "Could not preheat native drag entries.", {
        libraryId,
        assetCount: assetIds.length,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  },
  applyEntries: (libraryId, entries, mode) => {
    if (mode === "replace") {
      nativeAssetDragCache.replace(libraryId, entries as Parameters<NativeAssetDragCache["replace"]>[1]);
    } else {
      nativeAssetDragCache.upsert(libraryId, entries as Parameters<NativeAssetDragCache["upsert"]>[1]);
    }
    const dragWindow = mainWindow;
    if (dragWindow && !dragWindow.isDestroyed()) {
      if (mode === "replace") {
        dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
          type: "clear", libraryId,
        });
      }
      dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
        type: "ready", libraryId,
        assetIds: (entries as Parameters<NativeAssetDragCache["upsert"]>[1])
          .map((entry) => entry.assetId),
      });
    }
  },
});

function clearNativeAssetDragCache(libraryId: string): void {
  lastVisibleDragAssetIds.delete(libraryId);
  nativeAssetDragCache.clear(libraryId);
  nativeAssetDragPrimer.invalidate(libraryId);
  const dragWindow = mainWindow;
  if (dragWindow && !dragWindow.isDestroyed()) {
    dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
      type: "clear", libraryId,
    });
  }
}
/**
 * Serpent-1e3d4f: Chromium never persists custom-protocol responses on disk,
 * so every session re-reads preview bytes from (possibly remote) origin.
 * Mirror served image previews into userData and serve later sessions from
 * there. Image mimes only — video proxies/posters would thrash the budget
 * with Range-streamed large files.
 */
let previewCache: PreviewCache | undefined;
function initializePreviewCache(): void {
  if (process.env.SERPENT_PREVIEW_CACHE_DISABLED === "1") return;
  // E2E suites manipulate artifact files and rows directly; a mirror would
  // serve phantom bytes. Probes that verify the cache opt in explicitly.
  if (process.env.SERPENT_E2E === "1" && process.env.SERPENT_PREVIEW_CACHE_FORCE !== "1") {
    return;
  }
  const budgetBytes = Number(process.env.SERPENT_PREVIEW_CACHE_BUDGET_BYTES ?? "");
  const cacheLogEnabled = process.env.SERPENT_PREVIEW_CACHE_LOG === "1";
  previewCache = new PreviewCache({
    rootDir: path.join(app.getPath("userData"), "preview-cache"),
    budgetBytes: Number.isFinite(budgetBytes) && budgetBytes > 0 ? budgetBytes : 2 * 1024 * 1024 * 1024,
    onEvent: cacheLogEnabled
      ? (event) => logger?.info("preview-cache", `${event.kind} ${event.libraryId} ${event.artifactId}${event.detail ? ` ${event.detail}` : ""}`)
      : undefined,
  });
  void previewCache.evictToBudget();
}
/** Slice E: shared offscreen window that renders model thumbnails (Serpent-hnmg). */
let offscreenThumbnailRenderer: OffscreenThumbnailRenderer | undefined;
let quitAfterShutdown = false;
let applicationQuitting = false;
let applicationShutdownPromise: Promise<void> | null = null;
let updateHandoff = false;
let startupComplete = false;
const UPDATE_HANDOFF_EXIT_MS = 8_000;
let logger: AppLogger | undefined;
const VIEWER_TIMING_LOG = process.env.SERPENT_VIEWER_TIMING_LOG === "1";
let appLogPath: string | undefined;
let appUpdateService: AppUpdateService | undefined;
let automationExecutionJournal: AutomationExecutionJournal | undefined;
let embeddedMcpServer: EmbeddedMcpServer | undefined;
let embeddedMcpInitializationFailure: McpCredentialStoreError | undefined;
let automationCommandGateway: AutomationCommandGateway | undefined;
let mcpPermissionPolicyStore: McpPermissionPolicyStore | undefined;
let mcpOperationChallengeStore: McpOperationChallengeStore | undefined;
let mcpPermissionBroker: McpPermissionBroker | undefined;
let criticalConfirmationWindowManager: CriticalConfirmationWindowManager | undefined;
let criticalConfirmationBroker: RendererCriticalConfirmationBroker | undefined;
let mcpScriptApprovalBroker: RendererMcpScriptApprovalBroker | undefined;
let scriptRuntimeSupervisor: ScriptRuntimeSupervisor | undefined;
let pluginRuntimeSupervisor: PluginRuntimeSupervisor | undefined;
let pluginTrustedRuntimeSupervisor: PluginTrustedRuntimeSupervisor | undefined;
let pluginInputCaptureBroker: PluginInputCaptureBroker | undefined;
let pluginInputCaptureFlushTimer: NodeJS.Timeout | undefined;
let pluginActivationCoordinator: PluginActivationCoordinator | undefined;
let pluginJobScheduler: PluginJobScheduler | undefined;
let pluginProviderScheduler: PluginProviderScheduler | undefined;
let automationScriptFiles: AutomationScriptFileService | undefined;
let automationRecentScripts: AutomationRecentScriptsStore | undefined;
let pluginPackageManager: PluginPackageManager | undefined;
let pluginCommunityCatalogStore: PluginCommunityCatalogStore | undefined;
let pluginMcpToolProvider: PluginMcpToolProvider | undefined;

function ensurePluginCommunityCatalogStore(): PluginCommunityCatalogStore {
  pluginCommunityCatalogStore ??= new PluginCommunityCatalogStore({
    userDataDirectory: app.getPath('userData'),
    fetchImpl: ensureNetworkService().fetch,
  });
  return pluginCommunityCatalogStore;
}
const desktopUserStateStore = createDesktopUserStateStore();
const pluginAutomationContexts = new Map<string, AutomationExecutionContext>();

function buildPluginInputCaptureSessionsPayload(): PluginInputCaptureSessionsPayload {
  const sessions = pluginInputCaptureBroker?.activeSessions() ?? [];
  return {
    sessions: sessions.map((session) => ({
      sessionId: session.sessionId,
      scope: session.scope,
      ...(session.ownerViewId === undefined ? {} : { ownerViewId: session.ownerViewId }),
      keyboard: session.keyboard,
      pointer: session.pointer,
    })),
  };
}

function publishPluginInputCaptureSessionsToRenderer(): void {
  if (!mainWindow) return;
  mainWindow.webContents.send(
    PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL,
    buildPluginInputCaptureSessionsPayload(),
  );
}

function schedulePluginInputCaptureFlush(): void {
  if (pluginInputCaptureFlushTimer !== undefined) return;
  pluginInputCaptureFlushTimer = setTimeout(() => {
    pluginInputCaptureFlushTimer = undefined;
    pluginInputCaptureBroker?.flush();
  }, 0);
}
let windowsTray: WindowsTrayController | undefined;

/**
 * Known libraries for the native 资源库 menu, most recently opened first.
 * Read fresh on every (re)install so the section tracks the store; labels are
 * literal names, so no i18n resolution is needed for them.
 */
function nativeMenuRecentLibraries(): { path: string; name: string }[] {
  return readRecentLibraryEntries(recentLibraryPath(), (error) => {
    logger?.error("recent-library.read", error);
  }).map((entry) => ({ path: entry.path, name: entry.name }));
}

function recentLibraryPath(): string {
  return path.join(app.getPath("userData"), "recent-library.json");
}

function pendingLibraryCleanupPath(): string {
  return path.join(app.getPath("userData"), "pending-library-cleanup.json");
}

// Serpent-65d837: backoff schedule for asking the Worker to remove `.del-*`
// aside roots left behind by a disk deletion. Windows handles (Defender scan,
// Explorer, lingering `serpent://` streams) usually close within seconds, so a
// few short retries resolve it without user action; anything still remaining
// stays persisted and is retried on the next app launch.
const PENDING_CLEANUP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

let pendingCleanupRetry = 0;
let pendingCleanupRetryTimer: NodeJS.Timeout | undefined;

/**
 * Fire-and-forget: tells the Worker to remove every persisted `.del-*` aside
 * root, drops the paths that succeeded from the store, and keeps retrying the
 * remaining ones with a bounded backoff. Callers: after a deletion reported a
 * pending aside, and after the Worker becomes ready at startup.
 */
function retryPendingLibraryCleanups(): void {
  if (pendingCleanupRetryTimer) return;
  void runPendingLibraryCleanups(0);
}

async function runPendingLibraryCleanups(round: number): Promise<void> {
  const pendingPath = pendingLibraryCleanupPath();
  const asidePaths = readPendingCleanupAsidePaths(pendingPath, (error) => {
    logger?.error("pending-library-cleanup.read", error);
  });
  if (asidePaths.length === 0) return;
  if (!workerClient) return;
  let cleanedPaths: string[];
  let remainingPaths: string[];
  try {
    const outcome = await workerClient.request({
      type: "system.cleanup-pending-deletions",
      asidePaths,
    });
    if (outcome.ok && outcome.type === "system.cleanup-pending-deletions") {
      cleanedPaths = outcome.cleanedPaths;
      remainingPaths = outcome.remainingPaths;
    } else {
      cleanedPaths = [];
      remainingPaths = asidePaths;
    }
  } catch (error) {
    cleanedPaths = [];
    remainingPaths = asidePaths;
    logger?.error(
      "pending-library-cleanup.run",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  const stillPersisted = readPendingCleanupAsidePaths(pendingPath, (error) => {
    logger?.error("pending-library-cleanup.read", error);
  });
  const remainingSet = new Set(remainingPaths);
  const next = stillPersisted.filter((sidePath) => remainingSet.has(sidePath));
  if (next.length === 0) {
    writePendingCleanupAsidePaths(pendingPath, [], (error) => {
      logger?.error("pending-library-cleanup.write", error);
    });
    return;
  }
  writePendingCleanupAsidePaths(pendingPath, next, (error) => {
    logger?.error("pending-library-cleanup.write", error);
  });
  if (cleanedPaths.length > 0) {
    logger?.info("pending-library-cleanup.deferred", "Removed leftover library roots.", {
      cleanedCount: cleanedPaths.length,
    });
  }
  const delay = PENDING_CLEANUP_RETRY_DELAYS_MS[round];
  if (delay === undefined) {
    logger?.info("pending-library-cleanup.still-pending", "Pending cleanup will retry on next launch.", {
      remaining: next.length,
    });
    return;
  }
  pendingCleanupRetry = round + 1;
  pendingCleanupRetryTimer = setTimeout(() => {
    pendingCleanupRetryTimer = undefined;
    void runPendingLibraryCleanups(pendingCleanupRetry);
  }, delay);
}

function currentPluginCompatibilityPlatform():
  | { platform: 'darwin' | 'win32' | 'linux'; arch: 'arm64' | 'x64' | 'ia32' }
  | undefined {
  const platform = process.platform;
  const arch = process.arch;
  if ((platform !== 'darwin' && platform !== 'win32' && platform !== 'linux')
    || (arch !== 'arm64' && arch !== 'x64' && arch !== 'ia32')) {
    return undefined;
  }
  return { platform, arch };
}

function rememberOpenedLibrary(libraryPath: string, displayName: string, libraryId?: string): void {
  rememberRecentLibrary(
    recentLibraryPath(),
    { path: libraryPath, name: displayName, ...(libraryId === undefined ? {} : { libraryId }) },
    {
      onError: (error) => {
        logger?.error("recent-library.write", error);
      },
    },
  );
  refreshApplicationMenuRecentLibraries();
}

function installCurrentApplicationMenu(
  shortcutBindings: ReturnType<typeof readShortcutBindingsSnapshot> = readShortcutBindingsSnapshot(),
): void {
  installApplicationMenu({
    locale: appLocale,
    recentLibraries: nativeMenuRecentLibraries(),
    shortcutBindings,
  });
}

/**
 * Re-installs the native menu so its 资源库 section tracks the recent-library store.
 * Called after any recent-library mutation (open, forget, remove).
 */
function refreshApplicationMenuRecentLibraries(): void {
  if (process.platform !== "darwin") return;
  installCurrentApplicationMenu();
}

let extensionServer: ExtensionServer | undefined;
let segmentedMediaTransferManager: SegmentedMediaTransferManager | undefined;
let extensionBrowseFoldersStorePath: string | undefined;
const aiQueueScheduler = new AiQueueScheduler(processAiQueueBatch, {
  batchSize: AI_ANALYSIS_QUEUE_BATCH_SIZE,
  baseRetryDelayMs: DEFAULT_AI_RELIABILITY_SETTINGS.retryBaseDelayMs,
  maxRetryDelayMs: DEFAULT_AI_RELIABILITY_SETTINGS.retryMaxDelayMs,
  retryJitterRatio: DEFAULT_AI_RELIABILITY_SETTINGS.retryJitterRatio,
});

// Maps BrowserWindow.id to the active library/folder context for extension save.
const focusedContexts = new Map<
  number,
  { libraryId: string | null; selectedFolderId?: string }
>();
// Last Serpent window that published browse context or received OS focus.
let lastExtensionTargetWindowId: number | undefined;

// Keeps selected roots in Main. Renderer receives only an opaque, one-shot token.
const pendingRelinkPreviews = new RelinkPreviewStore();
const sourcePathCache = new SourcePathCache();

// Pending import source path (importId -> sourceFolderPath), remembered after validation.
const pendingImportSources = new Map<string, string>();

// External-library source chosen and validated; Renderer never receives the
// path. For archive sources this is the extracted temporary root. Cleared
// after destination is chosen, on inspect cancel, or when a new inspect starts.
let pendingEagleOpenSourcePath: string | undefined;
let pendingBillfishOpenSourcePath: string | undefined;
type ActiveLibraryOpenCancellation = { cancelled: boolean };
let activeLibraryOpenCancellation: ActiveLibraryOpenCancellation | undefined;
// A corrupt plugin trust file is recovered before the first window is loaded;
// keep a one-shot notice until Renderer has subscribed to shell notifications.
let pendingPluginDeviceStateRecoveryNotice = false;

// Archive-backed external libraries are extracted into Main-owned temporary
// directories. The Worker only receives the extracted root; these callbacks
// ensure the archive contents do not remain on disk after the operation.
const externalSourceCleanups = new Map<string, () => Promise<void>>();
const liveExternalLibraryStagingRoots = new Set<string>();

function externalLibraryStagingStorePath(): string {
  return path.join(app.getPath("userData"), "external-library-staging.json");
}

function persistExternalLibraryStagingRoot(root: string): void {
  const storePath = externalLibraryStagingStorePath();
  const current = readExternalLibraryStagingRoots(storePath, (error) => {
    logger?.error("external-library.staging-store.read", error);
  });
  writeExternalLibraryStagingRoots(storePath, [...current, root], (error) => {
    logger?.error("external-library.staging-store.write", error);
  });
}

function forgetExternalLibraryStagingRoot(root: string): void {
  const storePath = externalLibraryStagingStorePath();
  const current = readExternalLibraryStagingRoots(storePath, (error) => {
    logger?.error("external-library.staging-store.read", error);
  });
  writeExternalLibraryStagingRoots(
    storePath,
    current.filter((value) => value !== root),
    (error) => {
      logger?.error("external-library.staging-store.write", error);
    },
  );
}

function rememberExternalSource(materialized: MaterializedExternalLibrarySource): string {
  externalSourceCleanups.set(materialized.sourceRootPath, materialized.cleanup);
  return materialized.sourceRootPath;
}

async function cleanupExternalSource(sourceRootPath: string | undefined): Promise<void> {
  if (!sourceRootPath) return;
  const cleanup = externalSourceCleanups.get(sourceRootPath);
  if (!cleanup) return;
  try {
    await cleanup();
    externalSourceCleanups.delete(sourceRootPath);
  } catch (error) {
    logger?.error("external-library.archive-cleanup", error);
  }
}

async function cleanupAllExternalSources(): Promise<void> {
  const sourceRoots = [...externalSourceCleanups.keys()];
  await Promise.all(sourceRoots.map((sourceRootPath) => cleanupExternalSource(sourceRootPath)));
}

async function materializeSelectedExternalLibrary(input: {
  readonly sourcePath: string;
  readonly kind: "eagle" | "billfish";
  readonly fallbackDirectory?: string;
}): Promise<MaterializedExternalLibrarySource> {
  return materializeExternalLibrarySource({
    sourcePath: input.sourcePath,
    kind: input.kind,
    preferredTempDirectory: tmpdir(),
    fallbackTempDirectory: input.fallbackDirectory,
    registerStagingRoot: (root) => {
      liveExternalLibraryStagingRoots.add(root);
      persistExternalLibraryStagingRoot(root);
    },
    unregisterStagingRoot: (root) => {
      liveExternalLibraryStagingRoots.delete(root);
      forgetExternalLibraryStagingRoot(root);
    },
  });
}

function fallbackDirectoryForLibraryId(libraryId: string): string | undefined {
  const entries = readRecentLibraryEntries(recentLibraryPath(), (error) => {
    logger?.error("recent-library.read", error);
  });
  const match = entries.find((entry) => entry.libraryId === libraryId);
  if (match?.path) return path.dirname(path.resolve(match.path));
  const active = readActiveLibraryPath(recentLibraryPath(), (error) => {
    logger?.error("recent-library.read", error);
  });
  return active ? path.dirname(path.resolve(active)) : undefined;
}

async function sweepOrphanExternalLibraryStagingOnStartup(): Promise<void> {
  const storePath = externalLibraryStagingStorePath();
  const registered = readExternalLibraryStagingRoots(storePath, (error) => {
    logger?.error("external-library.staging-store.read", error);
  });
  try {
    const result = await sweepOrphanExternalLibraryStaging({
      registeredRoots: registered,
      searchParents: [tmpdir()],
      liveRoots: liveExternalLibraryStagingRoots,
    });
    writeExternalLibraryStagingRoots(storePath, result.remaining, (error) => {
      logger?.error("external-library.staging-store.write", error);
    });
    if (result.removed.length > 0) {
      logger?.info("external-library.staging-sweep", "Removed leftover extract directories.", {
        removedCount: result.removed.length,
      });
    }
    if (result.failed.length > 0) {
      logger?.error(
        "external-library.staging-sweep",
        new Error("Could not remove leftover extract directories."),
        { failedCount: result.failed.length },
      );
    }
  } catch (error) {
    logger?.error("external-library.staging-sweep", error);
  }
}

// Pending import libraryId (importId -> libraryId), for auto-analyze after import.
const pendingImportLibraries = new Map<string, string>();

// Pending drop/paste collection destinations survive the conflict dialog. The
// actual import is already durable in Worker staging before Main stores this.
const pendingImportCollections = new Map<string, string>();

type StoredImageSequenceOffer = ImageSequenceImportOffer;

const pendingImageSequenceOffers = new Map<
  string,
  {
    offer: StoredImageSequenceOffer;
    expiresAt: number;
    nextSequenceIndex: number;
  }
>();

function rememberImageSequenceOffer(
  offer: StoredImageSequenceOffer,
): StoredImageSequenceOffer {
  const offerId = randomUUID();
  pendingImageSequenceOffers.set(offerId, {
    offer,
    expiresAt: Date.now() + 10 * 60_000,
    nextSequenceIndex: 0,
  });
  for (const [id, entry] of pendingImageSequenceOffers) {
    if (entry.expiresAt <= Date.now()) pendingImageSequenceOffers.delete(id);
  }
  return {
    defaultFps: offer.defaultFps,
    libraryId: offer.libraryId,
    offerId,
    sequences: offer.sequences.map((sequence) => ({
      displayName: sequence.displayName,
      extension: sequence.extension,
      firstFrame: sequence.firstFrame,
      frameCount: sequence.frameCount,
      height: sequence.height,
      lastFrame: sequence.lastFrame,
      numberStyle: sequence.numberStyle,
      numericWidth: sequence.numericWidth,
      prefix: sequence.prefix,
      width: sequence.width,
    })),
    ...(offer.targetFolderId ? { targetFolderId: offer.targetFolderId } : {}),
    ...(offer.targetCollectionId
      ? { targetCollectionId: offer.targetCollectionId }
      : {}),
  };
}

// ── AI Config ────────────────────────────────────────────────────────────

interface AiConfig {
  apiFormat: AiApiFormat;
  model: string;
  /** Empty = official default for the selected API format. */
  baseUrl: string;
  descriptionEnabled: boolean;
  tagEnabled: boolean;
  ratingEnabled: boolean;
  analysisSettings: AiAnalysisSettings;
  concurrencyLimit: number;
  /** Longest edge for images uploaded to analysis (default 2048 / 2K). */
  maxAnalysisImageEdgePx: number;
  reliabilitySettings: AiReliabilitySettings;
  languages: Array<"zh-CN" | "en" | "ja" | "ko">;
  autoAnalyzeEnabled: boolean;
  disclaimerAccepted: boolean;
}

type LegacyAiConfig = Partial<AiConfig> & {
  provider?: string;
  language?: string;
  apiFormat?: string;
  languages?: unknown;
};

const DEFAULT_AI_CONFIG: AiConfig = {
  apiFormat: DEFAULT_AI_API_FORMAT,
  model: DEFAULT_AI_MODELS[DEFAULT_AI_API_FORMAT],
  baseUrl: "",
  descriptionEnabled: true,
  tagEnabled: true,
  ratingEnabled: true,
  analysisSettings: { ...DEFAULT_AI_ANALYSIS_SETTINGS },
  concurrencyLimit: DEFAULT_AI_ANALYSIS_CONCURRENCY,
  maxAnalysisImageEdgePx: DEFAULT_AI_ANALYSIS_IMAGE_EDGE_PX,
  reliabilitySettings: { ...DEFAULT_AI_RELIABILITY_SETTINGS },
  languages: ["zh-CN", "en"],
  autoAnalyzeEnabled: false,
  disclaimerAccepted: false,
};

function aiConfigPath(): string {
  return path.join(app.getPath("userData"), "ai-config.json");
}

function aiProfilesPath(): string {
  return path.join(app.getPath("userData"), "ai-profiles.json");
}

function aiAnalysisSettingsPath(): string {
  return path.join(app.getPath("userData"), "ai-analysis-settings.json");
}

function aiProfileMigrationPath(): string {
  return path.join(app.getPath("userData"), "ai-profile-migration.json");
}

function aiProfileTransactionPath(): string {
  return path.join(app.getPath("userData"), "ai-profile-transaction.json");
}

function aiKeyPath(): string {
  return path.join(app.getPath("userData"), "ai-key.enc");
}

function aiProfileKeyPath(id: string): string {
  return path.join(app.getPath("userData"), "ai-profile-keys", `${id}.bin`);
}

// ── Serpent-xffq: 同步服务器（全局）与库绑定持久化 ───────────────────
function syncServersPath(): string {
  return path.join(app.getPath("userData"), "sync-servers.json");
}

function syncBindingsPath(): string {
  return path.join(app.getPath("userData"), "sync-bindings.json");
}

function readSyncServers(): SyncServerRecord[] {
  const result = readUserJsonFile(syncServersPath());
  if (result.status === "ok") {
    if (Array.isArray(result.value)) return result.value as SyncServerRecord[];
    quarantineUnreadableUserFile(syncServersPath());
  }
  return [];
}

function writeSyncServers(servers: SyncServerRecord[]): void {
  writeAtomicJsonFile(syncServersPath(), JSON.stringify(servers, null, 2));
}

function readSyncBindings(): Record<string, SyncBindingRecord> {
  const result = readUserJsonFile(syncBindingsPath());
  if (result.status === "ok") {
    const value = result.value;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, SyncBindingRecord>;
    }
    quarantineUnreadableUserFile(syncBindingsPath());
  }
  return {};
}

function writeSyncBindings(bindings: Record<string, SyncBindingRecord>): void {
  writeAtomicJsonFile(syncBindingsPath(), JSON.stringify(bindings, null, 2));
}

function embeddingModelsPath(): string {
  return path.join(app.getPath("userData"), "embedding-models.json");
}

function readEmbeddingModels(): unknown {
  const result = readUserJsonFile(embeddingModelsPath());
  return result.status === "ok" ? result.value : null;
}

function writeEmbeddingModels(catalog: EmbeddingModelCatalog): void {
  writeAtomicJsonFile(embeddingModelsPath(), JSON.stringify(catalog, null, 2));
}

function embeddingServicesPath(): string {
  return path.join(app.getPath("userData"), "embedding-services.json");
}

function readEmbeddingServices(): unknown {
  const result = readUserJsonFile(embeddingServicesPath());
  return result.status === "ok" ? result.value : null;
}

function writeEmbeddingServices(catalog: EmbeddingServiceCatalog): void {
  writeAtomicJsonFile(embeddingServicesPath(), JSON.stringify(catalog, null, 2));
}

function embeddingBindingsPath(): string {
  return path.join(app.getPath("userData"), "embedding-library-bindings.json");
}

function readEmbeddingBindings(): Record<string, EmbeddingLibraryBinding> {
  const result = readUserJsonFile(embeddingBindingsPath());
  if (result.status !== "ok") return {};
  try {
    return parseEmbeddingBindings(result.value);
  } catch {
    quarantineUnreadableUserFile(embeddingBindingsPath());
    return {};
  }
}

function writeEmbeddingBindings(bindings: Record<string, EmbeddingLibraryBinding>): void {
  writeAtomicJsonFile(embeddingBindingsPath(), JSON.stringify(bindings, null, 2));
}

function embeddingServiceKeyPath(id: string): string {
  return path.join(app.getPath("userData"), "embedding-service-keys", `${id}.bin`);
}

function readEmbeddingServiceKey(id: string): string | null {
  try {
    return safeStorage.decryptString(readFileSync(embeddingServiceKeyPath(id)));
  } catch {
    return null;
  }
}

function writeEmbeddingServiceKey(id: string, apiKey: string): void {
  const filePath = embeddingServiceKeyPath(id);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, safeStorage.encryptString(apiKey));
}

function deleteEmbeddingServiceKey(id: string): void {
  rmSync(embeddingServiceKeyPath(id), { force: true });
}

function resolveSyncServerCredentials(serverId: string): {
  baseUrl: string;
  username?: string;
  password?: string;
  allowInsecureTls: boolean;
} | null {
  const server = readSyncServers().find((entry) => entry.id === serverId);
  if (!server) return null;
  let password: string | undefined;
  if (server.passwordEncrypted) {
    try {
      password = safeStorage.decryptString(Buffer.from(server.passwordEncrypted, "base64"));
    } catch {
      password = undefined;
    }
  }
  return {
    baseUrl: server.baseUrl,
    username: server.username,
    password,
    allowInsecureTls: server.allowInsecureTls,
  };
}

function normalizeLegacyAiAnalysisPreferences(
  parsed: LegacyAiConfig | null,
): AiAnalysisPreferences {
  return normalizeAiAnalysisPreferences(parsed);
}

function readAiProfileCatalog(required = false): AiProfileCatalog {
  recoverAiProfileTransactionIfPresent();
  const raw = readAtomicJsonFile(aiProfilesPath());
  if (raw === undefined) {
    if (required) throw new Error("AI profile catalog is missing after migration.");
    return emptyAiProfileCatalog();
  }
  return parseAiProfileCatalog(JSON.parse(raw) as unknown);
}

function aiProfileTransactionIo(): AiProfileTransactionIo {
  return {
    readJournal: () => readAtomicJsonFile(aiProfileTransactionPath()) ?? null,
    writeJournal: (contents) => writeAtomicJsonFile(aiProfileTransactionPath(), contents),
    writeCredential: (profileId, encryptedCredentialBase64) => {
      const filename = aiProfileKeyPath(profileId);
      mkdirSync(path.dirname(filename), { recursive: true });
      writeFileSync(filename, Buffer.from(encryptedCredentialBase64, "base64"), {
        mode: 0o600,
        flush: true,
      });
    },
    deleteCredential: (profileId) => deleteAiProfileCredential(profileId),
    writeCatalog: (catalog) => {
      writeAtomicJsonFile(aiProfilesPath(), JSON.stringify(catalog, null, 2));
    },
    deleteJournal: () => rmSync(aiProfileTransactionPath(), { force: true }),
  };
}

function recoverAiProfileTransactionIfPresent(): void {
  recoverAiProfileTransactionFromJournal(aiProfileTransactionIo());
}

function commitAiProfileCatalogTransaction(
  profileId: string,
  catalog: AiProfileCatalog,
  credential: AiProfileCredentialMutation,
): void {
  commitAiProfileTransactionToJournal({
    version: 1,
    profileId,
    credential,
    catalog,
  }, aiProfileTransactionIo());
}

function readAiAnalysisPreferences(): AiAnalysisPreferences {
  const raw = readAtomicJsonFile(aiAnalysisSettingsPath());
  if (raw === undefined) return normalizeLegacyAiAnalysisPreferences(null);
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI analysis preferences have an invalid structure.");
  }
  return normalizeAiAnalysisPreferences(parsed);
}

function hasAiProfileCredential(profileId: string): boolean {
  return existsSync(aiProfileKeyPath(profileId));
}

function readAiProfileCredential(profileId: string): string {
  try {
    return safeStorage.decryptString(readFileSync(aiProfileKeyPath(profileId)));
  } catch {
    throw new Error("AI API key not configured or could not be decrypted.");
  }
}

function writeAiProfileCredential(profileId: string, apiKey: string): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Secure credential storage is unavailable.");
  }
  const filename = aiProfileKeyPath(profileId);
  mkdirSync(path.dirname(filename), { recursive: true });
  writeFileSync(filename, safeStorage.encryptString(apiKey), { mode: 0o600, flush: true });
}

function deleteAiProfileCredential(profileId: string): void {
  rmSync(aiProfileKeyPath(profileId), { force: true });
}

function cleanupOrphanAiProfileCredentials(catalog: AiProfileCatalog): void {
  const directory = path.join(app.getPath("userData"), "ai-profile-keys");
  if (!existsSync(directory)) return;

  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    logger?.error("ai.profile-keys.orphan-cleanup", error);
    return;
  }

  const knownProfileIds = new Set(catalog.profiles.map((profile) => profile.id));
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
    const profileId = entry.name.slice(0, -".bin".length);
    if (!isAiProfileId(profileId) || knownProfileIds.has(profileId)) continue;
    try {
      rmSync(path.join(directory, entry.name), { force: true });
    } catch (error) {
      // Migration is still usable; this runs on every load so failed removals retry.
      logger?.error("ai.profile-keys.orphan-cleanup", error);
    }
  }
}

function ensureAiProfileMigration(): void {
  recoverAiProfileTransactionIfPresent();
  const markerPath = aiProfileMigrationPath();
  const markerContents = readAtomicJsonFile(markerPath);
  let markerVersion: number | null = null;
  if (markerContents !== undefined) {
    const marker: unknown = JSON.parse(markerContents);
    if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
      throw new Error("AI profile migration marker has an invalid structure.");
    }
    const version = (marker as { version?: unknown }).version;
    if (version !== 1) throw new Error("AI profile migration marker has an unsupported version.");
    markerVersion = version;
  }

  runAiProfileMigrationStartup<LegacyAiConfig, void>({
    markerVersion,
    readLegacyConfig: () => readFileSync(aiConfigPath()),
    recoverCompletedMigration: () => {
      const catalog = readAiProfileCatalog(true);
      cleanupOrphanAiProfileCredentials(catalog);
      cleanupLegacyAiConfig();
    },
    migrate: (legacy) => {
      const legacyKeyExists = existsSync(aiKeyPath());
      migrateAiProfileStorage({
        markerExists: () => false,
        readCatalog: () => existsSync(aiProfilesPath()) ? readAiProfileCatalog() : null,
        cleanupOrphanCredentials: cleanupOrphanAiProfileCredentials,
        readPreferences: () => {
          if (!existsSync(aiAnalysisSettingsPath())) return null;
          return JSON.parse(readFileSync(aiAnalysisSettingsPath(), "utf-8")) as unknown;
        },
        legacyProfile: legacy !== null || legacyKeyExists
          ? legacyAiConnectionProfile({
              apiFormat: legacy?.apiFormat,
              provider: legacy?.provider,
              model: legacy?.model,
              baseUrl: legacy?.baseUrl,
            })
          : null,
        readLegacyCredential: () => legacyKeyExists
          ? safeStorage.decryptString(readFileSync(aiKeyPath()))
          : null,
        writeCredential: writeAiProfileCredential,
        verifyCredential: (profileId) => { readAiProfileCredential(profileId); },
        defaultPreferences: normalizeLegacyAiAnalysisPreferences(null),
        normalizeLegacyPreferences: () => legacy
          ? normalizeLegacyAiAnalysisPreferences(legacy)
          : null,
        writeCatalog: (catalog) => {
          writeAtomicJsonFile(aiProfilesPath(), JSON.stringify(catalog, null, 2));
        },
        writePreferences: (preferences) => {
          writeAtomicJsonFile(aiAnalysisSettingsPath(), JSON.stringify(preferences, null, 2));
        },
        writeMarker: () => {
          writeAtomicJsonFile(markerPath, JSON.stringify({ version: 1 }, null, 2));
        },
        cleanupLegacy: cleanupLegacyAiConfig,
      });
    },
  });
}

function cleanupLegacyAiConfig(): void {
  try {
    rmSync(aiConfigPath(), { force: true });
    rmSync(aiKeyPath(), { force: true });
  } catch (error) {
    logger?.error("ai.profile-migration.cleanup", error);
  }
}

function loadAiConfig(): AiConfig & {
  hasKey: boolean;
  activeProfileId: string | null;
  profiles: ReturnType<typeof summarizeAiProfiles>;
} {
  try {
    ensureAiProfileMigration();
    const catalog = readAiProfileCatalog();
    const profile = catalog.profiles.find((item) => item.id === catalog.activeProfileId);
    const preferences = readAiAnalysisPreferences();
    return {
      ...(profile ?? {
        apiFormat: DEFAULT_AI_CONFIG.apiFormat,
        model: DEFAULT_AI_CONFIG.model,
        baseUrl: DEFAULT_AI_CONFIG.baseUrl,
      }),
      ...preferences,
      activeProfileId: profile?.id ?? null,
      profiles: summarizeAiProfiles(catalog, hasAiProfileCredential),
      hasKey: profile ? hasAiProfileCredential(profile.id) : false,
    };
  } catch (error) {
    if (error instanceof AiProfileStorageError) throw error;
    throw new AiProfileStorageError(error);
  }
}

function saveAiConfig(config: AiConfig): void {
  ensureAiProfileMigration();
  const preferences: AiAnalysisPreferences = {
    descriptionEnabled: config.descriptionEnabled,
    tagEnabled: config.tagEnabled,
    ratingEnabled: config.ratingEnabled,
    analysisSettings: config.analysisSettings,
    concurrencyLimit: config.concurrencyLimit,
    maxAnalysisImageEdgePx: config.maxAnalysisImageEdgePx,
    reliabilitySettings: config.reliabilitySettings,
    languages: config.languages,
    autoAnalyzeEnabled: config.autoAnalyzeEnabled,
    disclaimerAccepted: config.disclaimerAccepted,
  };
  writeAtomicJsonFile(aiAnalysisSettingsPath(), JSON.stringify(preferences, null, 2));
}

function saveAiConnectionProfile(
  draft: AiConnectionProfileDraft & { apiKey?: string; clearCredential?: boolean },
): string {
  ensureAiProfileMigration();
  const catalog = readAiProfileCatalog();
  const profileId = draft.id ?? createAiProfileId();
  const next = saveAiProfileInCatalog(catalog, { ...draft, id: profileId });
  const key = draft.apiKey?.trim();
  let credential: AiProfileCredentialMutation = { kind: "preserve" };
  if (key) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Secure credential storage is unavailable.");
    }
    credential = {
      kind: "write",
      encryptedCredentialBase64: safeStorage.encryptString(key).toString("base64"),
    };
  } else if (draft.clearCredential) {
    credential = { kind: "delete" };
  }
  commitAiProfileCatalogTransaction(profileId, next, credential);
  return profileId;
}

function activateAiConnectionProfile(profileId: string): void {
  ensureAiProfileMigration();
  if (!hasAiProfileCredential(profileId)) {
    throw new AiProfileValidationError("AI profile has no saved credential.");
  }
  readAiProfileCredential(profileId);
  const next = activateAiProfile(readAiProfileCatalog(), profileId);
  commitAiProfileCatalogTransaction(profileId, next, { kind: "preserve" });
}

function deleteAiConnectionProfile(profileId: string): void {
  ensureAiProfileMigration();
  const catalog = readAiProfileCatalog();
  const next = deleteAiProfile(catalog, profileId);
  commitAiProfileCatalogTransaction(profileId, next, { kind: "delete" });
}

function getDecryptedApiKey(): string {
  const activeProfileId = loadAiConfig().activeProfileId;
  return resolveAiCredential(
    activeProfileId,
    hasCompletedAiProfileMigration(),
    readAiProfileCredential,
    () => {
      // Keep the previous installation usable if migration cannot finish
      // because the new profile files or secure storage are temporarily unavailable.
      try {
        return safeStorage.decryptString(readFileSync(aiKeyPath()));
      } catch {
        throw new Error("AI API key not configured.");
      }
    },
  );
}

function hasCompletedAiProfileMigration(): boolean {
  try {
    const marker = JSON.parse(readFileSync(aiProfileMigrationPath(), "utf-8")) as {
      version?: unknown;
    };
    return marker.version === 1;
  } catch {
    return false;
  }
}

function getDecryptedProfileApiKey(profileId: string): string {
  try {
    if (!readAiProfileCatalog().profiles.some((profile) => profile.id === profileId)) {
      throw new Error("AI profile does not exist.");
    }
    return readAiProfileCredential(profileId);
  } catch (error) {
    if (error instanceof AiProfileStorageError) throw error;
    throw new AiProfileStorageError(error);
  }
}

const libraryAiSettingsCache = new Map<string, LibraryAiSettings>();

async function refreshLibraryAiSettingsCache(libraryId: string): Promise<LibraryAiSettings> {
  if (!workerClient?.available) {
    return libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
  }
  const result = await workerClient.request({
    type: "ai.library-settings.get",
    libraryId,
  });
  if (result.ok && result.type === "ai.library-settings.got") {
    const normalized = normalizeLibraryAiSettings(result.settings);
    libraryAiSettingsCache.set(libraryId, normalized);
    return normalized;
  }
  return libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
}

async function getCachedOrLoadLibraryAiSettings(libraryId: string): Promise<LibraryAiSettings> {
  const cached = libraryAiSettingsCache.get(libraryId);
  if (cached) return cached;
  return refreshLibraryAiSettingsCache(libraryId);
}

async function resolveLibraryAiConfig(libraryId: string) {
  const globalConfig = loadAiConfig();
  const librarySettings = await getCachedOrLoadLibraryAiSettings(libraryId);
  return resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings);
}

async function saveLibraryAiSettings(input: {
  libraryId: string;
  modelConfig: LibraryAiModelConfig | null;
  rulesConfig: LibraryAiRulesConfig | null;
}): Promise<LibraryAiSettings> {
  if (!workerClient) throw new Error("Library Worker is unavailable.");
  const result = await workerClient.request({
    type: "ai.library-settings.set",
    libraryId: input.libraryId,
    modelConfig: input.modelConfig,
    rulesConfig: input.rulesConfig,
  });
  if (!result.ok || result.type !== "ai.library-settings.saved") {
    throw new Error("Failed to persist library AI settings.");
  }
  const normalized = normalizeLibraryAiSettings(result.settings);
  libraryAiSettingsCache.set(input.libraryId, normalized);
  return normalized;
}

function loadAiConfigForLibrarySync(libraryId: string) {
  const globalConfig = loadAiConfig();
  const librarySettings =
    libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
  return resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings).effective;
}

function getDecryptedApiKeyForLibrarySync(libraryId: string): string {
  const globalConfig = loadAiConfig();
  const librarySettings =
    libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
  const resolved = resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings);
  if (resolved.bindingStatus === "missing_profile") {
    throw new Error("Bound AI profile is missing on this device.");
  }
  if (resolved.resolvedProfileId) {
    return getDecryptedProfileApiKey(resolved.resolvedProfileId);
  }
  return getDecryptedApiKey();
}

function focusMainWindow(): boolean {
  return focusSerpentWindow(
    mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : undefined,
  );
}

let loopbackRelease: Promise<void> | undefined;

function releaseLoopbackListeners(): Promise<void> {
  if (loopbackRelease !== undefined) return loopbackRelease;
  const segmentedTransferClose = segmentedMediaTransferManager?.dispose() ?? Promise.resolve();
  segmentedMediaTransferManager = undefined;
  try {
    extensionServer?.server.close();
  } catch (error) {
    logger?.error("extension-server", error);
  }
  extensionServer = undefined;
  const mcpClose = embeddedMcpServer?.close() ?? Promise.resolve();
  loopbackRelease = Promise.all([segmentedTransferClose, mcpClose]).then(() => undefined).catch((error: unknown) => {
    logger?.error("automation.mcp.close", error);
  });
  return loopbackRelease;
}

function beginUpdateHandoff(): void {
  if (updateHandoff) return;
  updateHandoff = true;
  applicationQuitting = true;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.hide();
  }
  if (process.platform === "darwin") app.hide();
  void releaseLoopbackListeners();
  const exitTimer = setTimeout(() => {
    app.exit(0);
  }, UPDATE_HANDOFF_EXIT_MS);
  exitTimer.unref();
}

function suppressWindowDuringUpdateHandoff(window: BrowserWindow): void {
  if (shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return;
  if (!window.isDestroyed()) window.hide();
  window.once("ready-to-show", () => {
    if (
      !window.isDestroyed()
      && !shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })
    ) {
      window.hide();
    }
  });
}

function startupPreferencesPath(): string {
  return startupPreferencesFilePath(app.getPath("userData"));
}

function shortcutBindingsPath(): string {
  return shortcutBindingsFilePath(app.getPath("userData"));
}

function readShortcutBindingsSnapshot() {
  return readShortcutBindings(shortcutBindingsPath());
}

async function exportShortcutBindingsFile(): Promise<ShortcutFileExportResult> {
  const copy = resolveNativeDialogCopy(appLocale, "exportShortcuts");
  try {
    const e2ePath =
      process.env.SERPENT_E2E === "1"
        ? process.env.SERPENT_E2E_SHORTCUTS_EXPORT_PATH
        : undefined;
    let filePath = e2ePath;
    if (!filePath) {
      const options: Electron.SaveDialogOptions = {
        title: copy.title,
        buttonLabel: copy.buttonLabel,
        defaultPath: "serpent-shortcuts.json",
        filters: [{ name: copy.filterName ?? "JSON", extensions: ["json"] }],
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) {
        return { ok: false, error: "canceled", canceled: true };
      }
      filePath = result.filePath;
    }
    const bindings = readShortcutBindingsSnapshot();
    writeFileSync(filePath, `${JSON.stringify(bindings, null, 2)}\n`, "utf8");
    return { ok: true, path: filePath };
  } catch (error) {
    logger?.error("shortcuts.export", error);
    return { ok: false, error: "shortcut-export-failed" };
  } finally {
    ensureRendererKeyboardFocus(mainWindow, {
      reattachHwnd: true,
      reason: "shortcuts.export",
    });
  }
}

async function importShortcutBindingsFile(): Promise<ShortcutFileImportResult> {
  const copy = resolveNativeDialogCopy(appLocale, "importShortcuts");
  try {
    const e2ePath =
      process.env.SERPENT_E2E === "1"
        ? process.env.SERPENT_E2E_SHORTCUTS_IMPORT_PATH
        : undefined;
    let selected = e2ePath;
    if (!selected) {
      const options: Electron.OpenDialogOptions = {
        title: copy.title,
        buttonLabel: copy.buttonLabel,
        properties: ["openFile"],
        filters: [{ name: copy.filterName ?? "JSON", extensions: ["json"] }],
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      selected = result.filePaths[0];
      if (result.canceled || !selected) {
        return { ok: false, error: "canceled", canceled: true };
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(selected, "utf8"));
    } catch {
      return { ok: false, error: "invalid-shortcut-file" };
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      (parsed as { version?: unknown }).version !== 1 ||
      !(parsed as { platforms?: unknown }).platforms ||
      typeof (parsed as { platforms?: unknown }).platforms !== "object" ||
      Array.isArray((parsed as { platforms?: unknown }).platforms)
    ) {
      return { ok: false, error: "invalid-shortcut-file" };
    }
    const imported = parseShortcutBindings(parsed);
    const platform = shortcutPlatformFromProcess(process.platform);
    const validation = validateShortcutBindings(imported, platform);
    if (validation !== null) return { ok: false, error: validation };
    // Import only the current platform; the other platform's local settings
    // are preserved when a backup moves between Windows and macOS.
    const bindings = withPlatformBindings(
      readShortcutBindingsSnapshot(),
      platform,
      imported.platforms[platform],
    );
    writeShortcutBindings(shortcutBindingsPath(), bindings);
    installCurrentApplicationMenu(bindings);
    return { ok: true, bindings };
  } catch (error) {
    logger?.error("shortcuts.import", error);
    return { ok: false, error: "shortcut-import-failed" };
  } finally {
    ensureRendererKeyboardFocus(mainWindow, {
      reattachHwnd: true,
      reason: "shortcuts.import",
    });
  }
}

function storeShortcutBindings(input: unknown): ShortcutBindingsSetResult {
  const current = readShortcutBindingsSnapshot();
  const platform = shortcutPlatformFromProcess(process.platform);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, bindings: current, error: "invalid-shortcut-request" };
  }
  const record = input as { platform?: unknown; bindings?: unknown };
  if (record.platform !== platform) {
    return { ok: false, bindings: current, error: "invalid-shortcut-platform" };
  }
  if (
    !record.bindings ||
    typeof record.bindings !== "object" ||
    Array.isArray(record.bindings)
  ) {
    return { ok: false, bindings: current, error: "invalid-shortcut-bindings" };
  }

  const next: Record<string, ShortcutOverride> = {};
  for (const [actionId, value] of Object.entries(
    record.bindings as Record<string, unknown>,
  )) {
    if (value === null) {
      next[actionId] = null;
      continue;
    }
    const chord = parseShortcutChord(value);
    if (!chord) {
      return { ok: false, bindings: current, error: "invalid-shortcut-chord" };
    }
    const action = findShortcutAction(actionId);
    if (action?.customizable === false) {
      return { ok: false, bindings: current, error: "shortcut-fixed" };
    }
    if (action) {
      const reason = validateShortcutChord(chord, platform, action.scopes, actionId);
      if (reason !== null) {
        return { ok: false, bindings: current, error: "invalid-shortcut-chord" };
      }
    } else if (!Object.prototype.hasOwnProperty.call(current.platforms[platform], actionId)) {
      // Unknown ids are not accepted from a fresh renderer payload; existing
      // unknown entries are merged below so a downgrade does not lose data.
      continue;
    }
    next[actionId] = chord;
  }
  for (const [actionId, value] of Object.entries(current.platforms[platform])) {
    if (!(actionId in next) && !findShortcutAction(actionId)) {
      next[actionId] = value;
    }
  }

  const candidate = withPlatformBindings(current, platform, next);
  if (findAllShortcutConflicts(platform, candidate).length > 0) {
    return { ok: false, bindings: current, error: "shortcut-conflict" };
  }
  writeShortcutBindings(shortcutBindingsPath(), candidate);
  installCurrentApplicationMenu(candidate);
  return { ok: true, bindings: candidate };
}

function getOSLoginItemState(): {
  openAtLogin: boolean;
  executableWillLaunchAtLogin?: boolean;
  status?: string;
} {
  const state = app.getLoginItemSettings(
    process.platform === "win32" ? { args: [] } : undefined,
  );
  return {
    openAtLogin: state.openAtLogin,
    ...(process.platform === "win32"
      ? { executableWillLaunchAtLogin: state.executableWillLaunchAtLogin }
      : { status: state.status }),
  };
}

function readStartupPreferencesSnapshot(): StartupPreferencesSnapshot {
  const preferences = readStartupPreferences(startupPreferencesPath());
  return createStartupPreferencesSnapshot({
    platform: process.platform,
    packaged: app.isPackaged,
    e2e: process.env.SERPENT_E2E === "1",
    preferences,
    getLoginItemState: getOSLoginItemState,
    onReadError: (error) => logger?.error("startup.login-item", error),
  });
}

function storeStartupPreferences(input: unknown): StartupPreferencesSnapshot {
  const current = readStartupPreferences(startupPreferencesPath());
  const record = typeof input === "object" && input !== null ? input as {
    openAtLogin?: unknown;
  } : {};
  const preferences: StartupPreferences = {
    version: 1,
    openAtLogin: typeof record.openAtLogin === "boolean" ? record.openAtLogin : current.openAtLogin,
  };
  const snapshot = applyStartupLoginItem({
    platform: process.platform,
    packaged: app.isPackaged,
    e2e: process.env.SERPENT_E2E === "1",
    preferences,
    setLoginItemSettings: (settings) => {
      app.setLoginItemSettings({
        openAtLogin: settings.openAtLogin,
        ...(settings.args === undefined ? {} : { args: [...settings.args] }),
        ...(settings.enabled === undefined ? {} : { enabled: settings.enabled }),
      });
    },
    getLoginItemState: getOSLoginItemState,
  });
  if (!snapshot.registrationFailed) {
    writeStartupPreferences(startupPreferencesPath(), preferences);
  }
  return snapshot;
}

function handleSecondInstance(): void {
  if (!shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return;
  // A second launch while Vite is preparing its first module graph must not
  // reload the still-loading window and reset its mount deadline.
  focusMainWindow();
}

function focusSerpentWindow(windowId?: number): boolean {
  if (!shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return false;
  const target =
    windowId === undefined
      ? mainWindow
      : BrowserWindow.getAllWindows().find((window) => window.id === windowId);
  if (!target || target.isDestroyed()) return false;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
  return true;
}

/**
 * Isolated-session placement for `SERPENT_E2E_ISOLATED=1`: real E2E must keep
 * real `show()`/focus semantics (an earlier `showInactive` attempt broke
 * keyboard/focus tests and was reverted — see
 * docs/internal/development/2026-07-19-e2e-isolated-session-development-log.md), so
 * this only changes *where* the window appears, never how it is shown.
 * When a non-primary display exists, the window is placed fully within it;
 * on a single-display Mac there is no isolation available yet and the
 * window falls back to the primary display (logged, not silent).
 */
function resolveE2eIsolatedPlacement(
  defaultSize: { width: number; height: number },
): { x: number; y: number; width: number; height: number } | undefined {
  if (process.env.SERPENT_E2E_ISOLATED !== "1") return undefined;

  const displays = screen.getAllDisplays().map((display) => ({
    id: display.id,
    bounds: display.bounds,
  }));
  const primaryDisplayId = screen.getPrimaryDisplay().id;
  const placement = pickIsolatedWindowPlacement(
    displays,
    primaryDisplayId,
    defaultSize,
  );

  if (placement) {
    logger?.info(
      "e2e.isolated-window",
      "Placing the E2E window on a secondary display so it does not steal foreground focus.",
      { ...placement },
    );
    return placement;
  }

  logger?.info(
    "e2e.isolated-window",
    "SERPENT_E2E_ISOLATED=1 was set but no secondary display was detected; " +
      "falling back to the primary display. The E2E window will steal " +
      "foreground focus on this machine (documented limitation of Serpent-a1b).",
    { displayCount: displays.length },
  );
  return undefined;
}

function attachRendererDiagnostics(window: BrowserWindow): void {
  window.webContents.on(
    "console-message",
    (details) => {
      logRendererConsoleMessage(
        logger,
        details.level,
        details.message,
        details.lineNumber,
        details.sourceId,
      );
    },
  );
  window.webContents.on("render-process-gone", (_event, details) => {
    logRendererProcessGone(logger, window.id, details);
  });
  window.webContents.on("unresponsive", () => {
    logRendererUnresponsive(logger, window.id);
  });
  window.webContents.on("responsive", () => {
    logRendererResponsive(logger, window.id);
  });
}

async function createMainWindow(): Promise<void> {
  const defaultWidth = 1440;
  const defaultHeight = 900;
  const isolatedPlacement = resolveE2eIsolatedPlacement({
    width: defaultWidth,
    height: defaultHeight,
  });

  const devIcon = appIconImage();
  // Serpent-tluf: the macOS dock otherwise shows the default Electron icon
  // in dev builds (packaged apps ship the real .icns).
  if (process.platform === "darwin" && devIcon) {
    app.dock?.setIcon(devIcon);
  }

  const linuxRoundedCorners = shouldUseLinuxRoundedCorners();
  const window = new BrowserWindow({
    width: isolatedPlacement?.width ?? defaultWidth,
    height: isolatedPlacement?.height ?? defaultHeight,
    ...(isolatedPlacement
      ? { x: isolatedPlacement.x, y: isolatedPlacement.y }
      : {}),
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
    show: false,
    backgroundColor: "#111417",
    ...(devIcon ? { icon: devIcon } : {}),
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 16 },
        }
      : shouldUseFramelessTitleBar(process.platform)
        ? {
            // Serpent-znex: hide system title bar; renderer draws caption buttons.
            titleBarStyle: "hidden" as const,
          }
        : {}),
    ...(linuxRoundedCorners ? linuxRoundedWindowOptions() : {}),
    webPreferences: {
      preload: path.join(__dirname, "index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      // E2E performance modes keep frames running while hidden; native-gpu
      // measures the ordinary native window surface rather than offscreen paint.
      ...(e2eRenderingPolicy.offscreen
        ? { offscreen: true, backgroundThrottling: false }
        : e2eRenderingPolicy.disableBackgroundThrottling
          ? { backgroundThrottling: false }
          : {}),
    },
  });

  mainWindow = window;
  if (linuxRoundedCorners) attachLinuxRoundedCorners(window);
  window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    configureOnlineWebSession();
    delete (webPreferences as { preload?: string }).preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    params.partition = ONLINE_WEB_PARTITION;
    if (!params.src || !validateOnlineHttpUrl(params.src)) {
      event.preventDefault();
    }
  });
  window.webContents.on("did-attach-webview", (_event, webContents) => {
    const viewerContents = window.webContents;
    viewerEscapeParentByGuestId.set(webContents.id, viewerContents);
    const forwardViewerEscape = (
      event: Electron.Event,
      input: Electron.Input,
    ) => {
      if (
        !viewerEscapeActiveContents.has(viewerContents.id) ||
        input.type !== "keyDown" ||
        input.key !== "Escape" ||
        input.isComposing ||
        input.isAutoRepeat
      ) {
        return;
      }
      event.preventDefault();
      void dispatchEscapeToEmbeddedFrame(webContents, viewerContents, true);
    };
    webContents.on("before-input-event", forwardViewerEscape);
    webContents.once("destroyed", () => {
      webContents.removeListener("before-input-event", forwardViewerEscape);
      viewerEscapeParentByGuestId.delete(webContents.id);
    });
    webContents.setWindowOpenHandler(({ url }) => {
      const safe = validateOnlineHttpUrl(url);
      if (safe) void shell.openExternal(safe);
      return { action: "deny" };
    });
    webContents.on("will-navigate", (navEvent, targetUrl) => {
      if (targetUrl === "about:blank") {
        try {
          webContents.setAudioMuted(true);
          webContents.stop();
        } catch {
          // Ignore destroyed webContents.
        }
        return;
      }
      if (!validateOnlineHttpUrl(targetUrl)) navEvent.preventDefault();
    });
  });
  const mainContentsId = window.webContents.id;
  // Keep renderer diagnostics active in both development and packaged builds.
  // A blank window in a packaged build must leave the same evidence as one
  // started from Vite; idle windows produce no log entries.
  attachRendererDiagnostics(window);
  const showMainWindowIfAllowed = (): void => {
    // E2E can keep its renderer fully loaded and automatable without putting
    // a test window over the user's desktop session. An update handoff stays
    // hidden so a second launch cannot flash a window.
    const e2eShowInactive = process.env.SERPENT_E2E === "1"
      && process.env.SERPENT_E2E_SHOW_INACTIVE === "1";
    if (shouldShowMainWindowOnReady({
      updateHandoff,
      applicationQuitting,
      e2eHideWindow: process.env.SERPENT_E2E === "1"
        && process.env.SERPENT_E2E_HIDE_WINDOW === "1"
        && !e2eShowInactive,
    })) {
      if (window.isVisible()) return;
      if (e2eShowInactive) window.showInactive();
      else window.show();
    }
  };
  window.on("ready-to-show", showMainWindowIfAllowed);
  // Cleanup while webContents/HWND still exist (`closed` is too late).
  window.on("close", () => {
    viewerEscapeActiveContents.delete(window.webContents.id);
    clearViewerVideoShortcutCapture(mainContentsId);
  });
  window.on("closed", () => {
    if (mainWindow === window) {
      focusedContexts.delete(window.id);
      desktopUserStateStore.reset();
      mainWindow = undefined;
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.session.on("will-download", (event, item) => {
    if (item.getURL().startsWith("serpent-plugin:")) event.preventDefault();
  });
  // VIEWER-018: letter keys under CJK IME — Menu accelerators + IMM32 suspend
  // are primary on Windows; before-input remains a cross-platform fallback.
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return;
    const captureType = input.type === 'keyUp' ? 'keyup' : 'keydown';
    const captureResult = pluginInputCaptureBroker?.publish({
      target: { scope: 'application' },
      event: {
        type: captureType,
        timestamp: Date.now(),
        key: input.key,
        code: input.code,
        repeat: input.isAutoRepeat,
        altKey: input.alt,
        ctrlKey: input.control,
        metaKey: input.meta,
        shiftKey: input.shift,
        isComposing: input.isComposing,
      },
    });
    if (captureResult === 'delivered' || captureResult === 'queued') {
      event.preventDefault();
      return;
    }
    if (
      input.type === "keyDown" &&
      input.key === "Escape" &&
      !input.isComposing &&
      !input.isAutoRepeat &&
      viewerEscapeActiveContents.has(window.webContents.id)
    ) {
      const focusedFrame = window.webContents.focusedFrame;
      if (
        focusedFrame &&
        focusedFrame.frameTreeNodeId !== window.webContents.mainFrame.frameTreeNodeId
      ) {
        event.preventDefault();
        void dispatchEscapeToEmbeddedFrame(
          window.webContents,
          window.webContents,
          false,
        );
        return;
      }
    }
    if (
      input.type === 'keyDown'
      && !input.isAutoRepeat
      && !input.isComposing
      && !input.alt
      && !input.shift
      && input.code === 'KeyB'
      && (process.platform === 'darwin'
        ? (input.meta && !input.control)
        : (input.control && !input.meta))
    ) {
      event.preventDefault();
      window.webContents.send(APPLICATION_MENU_COMMAND_CHANNEL, 'window.toggle-side-panels');
      return;
    }
    if (shouldHideApplicationMenuBar(process.platform)) {
      const appAction = input.type === "keyDown"
        ? matchWindowsApplicationShortcut({
            key: input.key,
            code: input.code,
            keyCode: (input as { keyCode?: number }).keyCode,
            control: input.control,
            meta: input.meta,
            alt: input.alt,
            shift: input.shift,
            isAutoRepeat: input.isAutoRepeat,
          })
        : null;
      const repeatedAppAction = input.type === "keyDown" && input.isAutoRepeat
        ? isWindowsApplicationShortcut({
            key: input.key,
            code: input.code,
            keyCode: (input as { keyCode?: number }).keyCode,
            control: input.control,
            meta: input.meta,
            alt: input.alt,
            shift: input.shift,
          })
        : false;
      if (appAction || repeatedAppAction) {
        event.preventDefault();
        if (appAction) forwardApplicationShortcutToWindow(window, appAction);
        return;
      }
      const browseInput = {
        type: input.type,
        code: input.code,
        key: input.key,
        keyCode: (input as { keyCode?: number }).keyCode,
        control: input.control,
        meta: input.meta,
        alt: input.alt,
        shift: input.shift,
      };
      const browseAction = matchBrowseKeyboardShortcut(browseInput, {
        bindings: readShortcutBindingsSnapshot(),
        platform: shortcutPlatformFromProcess(process.platform),
      });
      if (browseAction) {
        if (browseAction === "copy-path") {
          event.preventDefault();
          forwardBrowseShortcut(window.webContents, browseAction, {
            key: input.key,
            code: input.code,
            ctrlKey: input.control,
            metaKey: input.meta,
            altKey: input.alt,
            shiftKey: input.shift,
          });
        } else {
          forwardBrowseShortcut(window.webContents, browseAction);
        }
      }
    }
    if (!isViewerVideoShortcutContentsActive(window.webContents.id)) {
      return;
    }
    const viewerScope = viewerShortcutScopeForContents(window.webContents.id);
    if (viewerScope === null) return;
    const viewerInput = {
      type: input.type,
      code: input.code,
      key: input.key,
      keyCode: (input as { keyCode?: number }).keyCode,
      control: input.control,
      meta: input.meta,
      alt: input.alt,
      shift: input.shift,
      isAutoRepeat: input.isAutoRepeat,
    };
    const bindings = readShortcutBindingsSnapshot();
    const platform = shortcutPlatformFromProcess(process.platform);
    const action = matchViewerVideoLetterShortcut(
      viewerInput,
      bindings,
      platform,
      viewerScope,
    );
    const repeatedViewerAction = input.type === "keyDown" && input.isAutoRepeat
      ? matchViewerVideoLetterShortcut(
        { ...viewerInput, isAutoRepeat: false },
        bindings,
        platform,
        viewerScope,
      )
      : null;
    if (!action && !repeatedViewerAction) return;
    event.preventDefault();
    const forward = viewerShortcutRepeatForward(action, repeatedViewerAction);
    if (forward) {
      forwardViewerVideoShortcut(window.webContents, forward.action, {
        repeat: forward.repeat,
      });
    }
  });
  // Defense in depth (Serpent-46i9): even if a page-zoom accelerator sneaks
  // back into the menu, Chromium must not rescale the whole UI.
  void window.webContents.setVisualZoomLevelLimits(1, 1);
  // Serpent-znex: keep caption maximize/restore glyph in sync on Windows.
  if (shouldUseFramelessTitleBar(process.platform)) {
    bindWindowMaximizedEvents(window);
  }
  // macOS three-finger swipe (requires Trackpad → Swipe between pages).
  // Event is on BrowserWindow, not webContents.
  window.on("swipe", (_event, direction) => {
    sendToLiveWebContents(window.webContents, SHELL_SWIPE_CHANNEL, direction);
  });

  const publishWindowFocus = () => {
    if (window.isDestroyed()) return;
    if (window.isFocused()) {
      lastExtensionTargetWindowId = window.id;
    }
    sendToLiveWebContents(window.webContents, WINDOW_FOCUS_CHANNEL, {
      focused: window.isFocused(),
    });
  };
  window.on("focus", publishWindowFocus);
  window.on("blur", () => {
    pluginInputCaptureBroker?.releaseForWindowBlur();
    publishWindowFocus();
  });
  window.once("ready-to-show", publishWindowFocus);
  window.webContents.once("did-finish-load", () => {
    publishPluginInputCaptureSessionsToRenderer();
    if (pendingPluginDeviceStateRecoveryNotice) {
      pendingPluginDeviceStateRecoveryNotice = false;
      window.webContents.send(SHELL_NOTIFY_CHANNEL, {
        severity: 'warning',
        mode: 'toast',
        message: '插件授权设置已重置，原设置已备份；如需使用插件，请重新授权。',
      });
    }
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    let devModuleNetworkChanged = false;
    const devOrigin = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL).origin;
    const devSession = window.webContents.session;
    devSession.webRequest.onErrorOccurred(
      { urls: [`${devOrigin}/*`] },
      (details) => {
        if (details.webContentsId === window.webContents.id
          && details.resourceType === "script"
          && details.error === "net::ERR_NETWORK_CHANGED") {
          devModuleNetworkChanged = true;
        }
      },
    );
    window.once("closed", () => {
      devSession.webRequest.onErrorOccurred(null);
    });
    window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) return; // aborted
      const detail = [
        `Failed to load renderer (${errorCode}): ${errorDescription}`,
        validatedURL ? `URL: ${validatedURL}` : null,
        "If the window is black after npm start, a Vite port conflict is likely.",
        "Use `npm start` (auto free port) or free the process on 5173.",
      ]
        .filter(Boolean)
        .join("\n");
      logger?.error("main.window.load", detail);
      dialog.showErrorBox("Serpent renderer failed to load", detail);
    });
    try {
      await loadRendererDevUrl(window, MAIN_WINDOW_VITE_DEV_SERVER_URL, logger, {
        consumeNetworkChange: () => {
          const changed = devModuleNetworkChanged;
          devModuleNetworkChanged = false;
          return changed;
        },
        // A cold Vite module graph can leave a hidden BrowserWindow without a
        // first paint. Showing it after navigation lets Chromium schedule the
        // Renderer normally; the E2E hidden-window policy is still respected.
        onNavigated: () => {
          const visibleBefore = window.isVisible();
          showMainWindowIfAllowed();
          logger?.info("main.window.dev-navigation", "Renderer navigation completed.", {
            visibleBefore,
            visibleAfter: window.isVisible(),
          });
        },
      });
    } catch (error) {
      logger?.error("main.window.dev-load", error);
      dialog.showErrorBox(
        "Serpent renderer failed to load",
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  } else {
    await window.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }
}

function cancelled(): RendererResult {
  return { ok: false, error: createPublicError("CANCELLED") };
}

function isLibraryOpenRequest(request: RendererRequest): boolean {
  return request.type === "library.create.request"
    || request.type === "library.open.request"
    || request.type === "library.open-recent.request"
    || request.type === "library.open-eagle.request"
    || request.type === "library.open-billfish.request";
}

function getExtensionSaveRouting() {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  return resolveExtensionSaveRouting({
    focusedWindowId: focusedWindow?.id ?? null,
    contexts: focusedContexts,
    lastTargetWindowId: lastExtensionTargetWindowId ?? null,
    mainWindowId:
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : null,
  });
}

function getExtensionSaveContext() {
  return getExtensionSaveRouting().context;
}

async function handleListFolders(): Promise<ListFoldersDisposition> {
  if (!workerClient) {
    return { ok: false, status: 503, reason: "worker unavailable" };
  }

  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    return { ok: false, status: 503, reason: "no active library" };
  }

  const result = await workerClient.request({
    type: "folder.list",
    libraryId: saveContext.libraryId,
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
      reason: result.error.reason ?? result.error.code,
    };
  }
  if (result.type !== "folder.list") {
    return { ok: false, status: 500, reason: "unexpected worker response" };
  }

  let libraryDisplayName = "Serpent";
  const librariesResult = await workerClient.request({ type: "library.list" });
  if (librariesResult.ok && librariesResult.type === "library.list") {
    const match = librariesResult.libraries.find(
      (library) => library.libraryId === saveContext.libraryId,
    );
    if (match?.displayName) libraryDisplayName = match.displayName;
  }

  // 链接文件夹与 managed 文件夹并列作为扩展保存目标：worker 的 folder.list
  // 只列 managed，这里额外取 linked-folder.list 并按链接根 displayName 做
  // 命名空间前缀，避免与 managed 的 relativePath 撞树（Serpent-f6f779）。
  let linkedExtensionFolders: Array<{
    folderId: string;
    name: string;
    relativePath: string;
    assetCount: number;
  }> = [];
  const linkedResult = await workerClient.request({
    type: "linked-folder.list",
    libraryId: saveContext.libraryId,
  });
  if (linkedResult.ok && linkedResult.type === "linked-folder.list") {
    const rootNames = new Map(
      linkedResult.folders
        .filter((folder) => (folder.relativePath ?? "") === "")
        .map((folder) => [folder.folderId, folder.displayName]),
    );
    linkedExtensionFolders = linkedResult.folders.map((folder) => {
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
  }

  return {
    ok: true,
    libraryDisplayName,
    recentBrowsedFolderIds: (() => {
      let ids = extensionBrowseFoldersStorePath
        ? readExtensionBrowseFolderIds(
            extensionBrowseFoldersStorePath,
            saveContext.libraryId,
          )
        : [];
      if (saveContext.selectedFolderId) {
        ids = [
          saveContext.selectedFolderId,
          ...ids.filter((id) => id !== saveContext.selectedFolderId),
        ];
      }
      return ids;
    })(),
    folders: [
      ...result.folders.map((folder) => ({
        folderId: folder.folderId,
        name: folder.name,
        relativePath: folder.relativePath,
        assetCount: folder.directAssetCount,
      })),
      ...linkedExtensionFolders,
    ],
  };
}

async function handleListCollections(): Promise<ListCollectionsDisposition> {
  if (!workerClient) {
    return { ok: false, status: 503, reason: "worker unavailable" };
  }

  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    return { ok: false, status: 503, reason: "no active library" };
  }

  const result = await workerClient.request({
    type: "collection.list",
    libraryId: saveContext.libraryId,
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
      reason: result.error.reason ?? result.error.code,
    };
  }
  if (result.type !== "collection.list") {
    return { ok: false, status: 500, reason: "unexpected worker response" };
  }

  let libraryDisplayName = "Serpent";
  const librariesResult = await workerClient.request({ type: "library.list" });
  if (librariesResult.ok && librariesResult.type === "library.list") {
    const match = librariesResult.libraries.find(
      (library) => library.libraryId === saveContext.libraryId,
    );
    if (match?.displayName) libraryDisplayName = match.displayName;
  }

  return {
    ok: true,
    libraryDisplayName,
    collections: extensionCollectionSummaries(result.collections),
  };
}

async function handleSaveIntent(
  intent: SaveIntent,
): Promise<SaveIntentDisposition> {
  if (!workerClient) {
    return { accepted: false, status: 503, reason: "worker unavailable" };
  }

  const focusedWindow = BrowserWindow.getFocusedWindow();
  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    logger?.info(
      "extension-server.save",
      focusedWindow
        ? "No active library in focused window; dropping save intent."
        : "No focused Serpent window and no fallback browse context; dropping save intent.",
      {
        focusedWindowId: focusedWindow?.id ?? null,
        lastTargetWindowId: lastExtensionTargetWindowId ?? null,
        mainWindowId:
          mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : null,
        contextWindowCount: focusedContexts.size,
      },
    );
    return { accepted: false, status: 503, reason: "no active library" };
  }

  const targetFolderId =
    intent.targetFolderId !== undefined
      ? intent.targetFolderId ?? undefined
      : saveContext.selectedFolderId;

  const command: WorkerCommand = {
    type: "extension.save-from-url",
    libraryId: saveContext.libraryId,
    targetFolderId,
    sourcePageUrl: intent.sourcePageUrl,
    mediaUrl: intent.mediaUrl,
    mediaType: intent.mediaType,
  };

  try {
    const result = await workerClient.request(command);
    if (!result.ok) {
      logger?.error(
        "extension-server.save",
        new Error(`Save failed: ${result.error.message}`),
        {
          code: result.error.code,
          reason: result.error.reason,
        },
      );
      return mapWorkerSaveFailure(result);
    }
    logger?.info("extension-server.save", "Asset saved successfully.", {
      type: result.type,
    });
    if (result.type === "extension.asset-saved" && !result.duplicate) {
      void enqueueAutoAnalyzeAfterImport(saveContext.libraryId, [
        result.asset.assetId,
      ]);
    }
    return {
      accepted: true,
      ...(result.type === "extension.asset-saved" && result.duplicate
        ? { duplicate: true as const }
        : {}),
      ...(result.type === "extension.asset-saved"
        ? { assetId: result.asset.assetId }
        : {}),
    };
  } catch (error) {
    logger?.error("extension-server.save", error);
    throw error;
  }
}

async function handleSaveOnlineIntent(
  intent: SaveOnlineIntent,
): Promise<SaveIntentDisposition> {
  if (!workerClient) {
    return { accepted: false, status: 503, reason: "worker unavailable" };
  }

  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    return { accepted: false, status: 503, reason: "no active library" };
  }

  const targetFolderId =
    intent.targetFolderId !== undefined
      ? intent.targetFolderId ?? undefined
      : saveContext.selectedFolderId;

  const command: WorkerCommand = {
    type: "online.asset.create",
    libraryId: saveContext.libraryId,
    ...(targetFolderId ? { folderId: targetFolderId } : {}),
    url: intent.url,
    ...(intent.kind ? { kind: intent.kind } : {}),
    ...(intent.title?.trim() ? { title: intent.title.trim() } : {}),
  };

  try {
    const result = await workerClient.request(command);
    if (!result.ok) {
      logger?.error(
        "extension-server.save-online",
        new Error(`Online save failed: ${result.error.message}`),
        { code: result.error.code, reason: result.error.reason },
      );
      return mapWorkerSaveFailure(result);
    }
    logger?.info("extension-server.save-online", "Online asset saved successfully.");
    const onlineAssetId =
      "asset" in result && result.asset && typeof result.asset === "object" && "assetId" in result.asset && typeof result.asset.assetId === "string"
        ? result.asset.assetId
        : undefined;
    return {
      accepted: true,
      ...(onlineAssetId ? { assetId: onlineAssetId } : {}),
    };
  } catch (error) {
    logger?.error("extension-server.save-online", error);
    throw error;
  }
}

async function handleSaveUpload(
  upload: SaveUploadRequest,
): Promise<SaveUploadDisposition> {
  if (!workerClient) {
    return { accepted: false, status: 503, reason: "worker unavailable" };
  }

  const focusedWindow = BrowserWindow.getFocusedWindow();
  const saveRouting = getExtensionSaveRouting();
  const saveContext = saveRouting.context;
  if (!saveContext) {
    logger?.info(
      "extension-server.save-upload",
      focusedWindow
        ? "No active library in focused window; dropping upload."
        : "No focused Serpent window and no fallback browse context; dropping upload.",
      {
        focusedWindowId: focusedWindow?.id ?? null,
        lastTargetWindowId: lastExtensionTargetWindowId ?? null,
        mainWindowId:
          mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : null,
        contextWindowCount: focusedContexts.size,
      },
    );
    return { accepted: false, status: 503, reason: "no active library" };
  }
  if (upload.expectedLibraryId !== undefined && upload.expectedLibraryId !== saveContext.libraryId) {
    return { accepted: false, status: 409, reason: "the original library is no longer active" };
  }

  const targetFolderId = upload.targetCollectionId
    ? undefined
    : upload.targetFolderId !== undefined
      ? upload.targetFolderId ?? undefined
      : saveContext.selectedFolderId;

  const command: WorkerCommand = {
    type: "extension.save-from-file",
    kind: upload.kind,
    libraryId: saveContext.libraryId,
    targetFolderId,
    sourcePageUrl: upload.sourcePageUrl,
    mediaUrl: upload.mediaUrl,
    stagedFilePath: upload.stagedFilePath,
    contentType: upload.contentType,
    filename: upload.filename,
  };

  try {
    const result = await workerClient.request(command);
    if (!result.ok) {
      logger?.error(
        "extension-server.save-upload",
        new Error(`Upload save failed: ${result.error.message}`),
        {
          code: result.error.code,
          reason: result.error.reason,
        },
      );
      return mapWorkerSaveFailure(result);
    }
    if (result.type !== "extension.asset-saved") {
      return { accepted: false, status: 500, reason: "unexpected worker response" };
    }
    if (upload.targetCollectionId) {
      const added = await workerClient.request({
        type: "collection.assets.add",
        libraryId: saveContext.libraryId,
        collectionId: upload.targetCollectionId,
        assetIds: [result.asset.assetId],
      });
      if (!added.ok || added.type !== "collection.assets.added") {
        const detail = added.ok
          ? "unexpected worker response"
          : added.error.reason ?? added.error.code;
        return {
          accepted: false,
          status: !added.ok && added.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
          reason: `未能加入合集：${detail}`,
        };
      }
    }
    logger?.info("extension-server.save-upload", "Asset saved successfully.", {
      type: result.type,
      byteLength: upload.byteLength,
      assetId: result.asset.assetId,
    });
    if (upload.focusAppAfterSave) {
      focusSerpentWindow(saveRouting.targetWindowId ?? undefined);
    }
    if (upload.revealInLibrary) {
      publishExtensionSaveCompleted(saveRouting.targetWindowId, {
        type: "extension.save.completed",
        libraryId: saveContext.libraryId,
        asset: result.asset,
      });
    }
    if (!result.duplicate) {
      void enqueueAutoAnalyzeAfterImport(saveContext.libraryId, [
        result.asset.assetId,
      ]);
    }
    return {
      accepted: true,
      assetId: result.asset.assetId,
      ...(result.duplicate ? { duplicate: true as const } : {}),
    };
  } catch (error) {
    logger?.error("extension-server.save-upload", error);
    throw error;
  }
}

async function handleUndoExtensionAsset(
  assetId: string,
): Promise<{ ok: true } | { ok: false; status: number; reason: string }> {
  if (!workerClient) {
    return { ok: false, status: 503, reason: "worker unavailable" };
  }
  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    return { ok: false, status: 503, reason: "no active library" };
  }
  const result = await workerClient.request({
    type: "asset.trash",
    libraryId: saveContext.libraryId,
    assetIds: [assetId],
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
      reason: result.error.reason ?? result.error.message ?? result.error.code,
    };
  }
  return { ok: true };
}

async function handleMoveExtensionAsset(input: {
  assetId: string;
  targetFolderId: string | null;
}): Promise<{ ok: true } | { ok: false; status: number; reason: string }> {
  if (!workerClient) {
    return { ok: false, status: 503, reason: "worker unavailable" };
  }
  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    return { ok: false, status: 503, reason: "no active library" };
  }
  const result = await workerClient.request({
    type: "asset.move",
    libraryId: saveContext.libraryId,
    assetIds: [input.assetId],
    targetFolderId: input.targetFolderId,
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
      reason: result.error.reason ?? result.error.message ?? result.error.code,
    };
  }
  return { ok: true };
}

async function commitSegmentedMediaTransfer(
  transfer: SegmentedMediaCommitInput,
): Promise<{ duplicate?: true }> {
  if (!workerClient) throw new Error("Worker unavailable");
  const result = await workerClient.request({
    type: "extension.save-segmented-video",
    libraryId: transfer.target.libraryId,
    transferId: transfer.sessionId,
    ...(transfer.target.targetFolderId === undefined
      ? {}
      : { targetFolderId: transfer.target.targetFolderId }),
    sourcePageUrl: transfer.sourcePageUrl,
    mediaUrl: transfer.mediaUrl,
    stagingDirectory: transfer.stagingDirectory,
    contentType: "video/mp4",
    filename: transfer.filename,
    protocol: transfer.protocol,
    totalBytes: transfer.totalBytes,
    tracks: transfer.tracks,
  });
  if (!result.ok) {
    if (result.errorCode === "SEGMENTED_SOURCE_VALIDATION") {
      throw new SegmentedSourceValidationError(result.error.reason ?? "The selected video failed media validation.");
    }
    throw new Error(result.error.reason ?? result.error.code);
  }
  if (result.type !== "extension.asset-saved") throw new Error("Unexpected segmented media worker response");

  if (transfer.target.targetCollectionId) {
    const added = await workerClient.request({
      type: "collection.assets.add",
      libraryId: transfer.target.libraryId,
      collectionId: transfer.target.targetCollectionId,
      assetIds: [result.asset.assetId],
    });
    if (!added.ok || added.type !== "collection.assets.added") {
      throw new Error(added.ok ? "Unable to add the asset to its collection" : added.error.reason ?? added.error.code);
    }
  }
  logger?.info("extension-server.segmented-media", "Segmented video saved successfully.", {
    transferId: transfer.sessionId,
    byteLength: transfer.totalBytes,
    assetId: result.asset.assetId,
  });
  if (transfer.focusAppAfterSave) {
    focusSerpentWindow(transfer.target.targetWindowId ?? undefined);
  }
  if (transfer.revealInLibrary) {
    publishExtensionSaveCompleted(transfer.target.targetWindowId ?? null, {
      type: "extension.save.completed",
      libraryId: transfer.target.libraryId,
      asset: result.asset,
    });
  }
  if (!result.duplicate) {
    void enqueueAutoAnalyzeAfterImport(transfer.target.libraryId, [result.asset.assetId]);
  }
  return result.duplicate ? { duplicate: true } : {};
}

async function cancelSegmentedMediaWorkerTransfer(
  transferId: string,
): Promise<void> {
  if (!workerClient) return;
  const result = await workerClient.request({
    type: "extension.cancel-segmented-video",
    transferId,
  });
  if (!result.ok) throw new Error(result.error.reason ?? result.error.code);
  if (result.type !== "extension.segmented-video.cancelled") {
    throw new Error("Unexpected segmented media cancellation response");
  }
}

function publishLifecycle(event: RendererLifecycleEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(
    LIBRARY_LIFECYCLE_CHANNEL,
    parseRendererLifecycleEvent(event),
  );
}

async function closeOpenLibrariesBeforeReplacement(): Promise<string[]> {
  const previousPaths: string[] = [];
  if (!workerClient) return previousPaths;
  try {
    const listed = await workerClient.request({ type: "library.list" });
    if (!listed.ok || listed.type !== "library.list") return previousPaths;
    for (const library of listed.libraries) {
      previousPaths.push(library.libraryPath);
      try {
        const closed = await workerClient.request({
          type: "library.close",
          libraryId: library.libraryId,
        });
        if (!closed.ok || closed.type !== "library.closed") continue;
        clearNativeAssetDragCache(library.libraryId);
        clearActiveRecentLibrary(recentLibraryPath(), (error) => {
          logger?.error("recent-library.clear", error);
        });
        publishLifecycle({
          type: "library.closed",
          libraryId: library.libraryId,
        });
      } catch (error) {
        logger?.error("external-library-open.close-previous", error, {
          libraryId: library.libraryId,
        });
      }
    }
  } catch (error) {
    logger?.error("external-library-open.list-previous", error);
  }
  return previousPaths;
}

async function reopenLibrariesAfterFailedReplacement(
  libraryPaths: readonly string[],
): Promise<void> {
  if (!workerClient || libraryPaths.length === 0) return;
  for (const selectedLibraryPath of libraryPaths) {
    try {
      const opened = await workerClient.request({
        type: "library.open",
        selectedLibraryPath,
      });
      if (!opened.ok || opened.type !== "library.opened") continue;
      publishLifecycle({
        type: "library.opened",
        library: {
          libraryId: opened.library.libraryId,
          displayName: opened.library.displayName,
          displayPath: opened.library.libraryPath,
        },
        source: "replacement-restore",
      });
    } catch (error) {
      logger?.error("external-library-open.restore-previous", error, {
        selectedLibraryPath,
      });
    }
  }
}

function publishAssetChange(event: AssetChangeEvent): void {
  const parsed = parseAssetChangeEvent(event);
  // Asset changes can invalidate a cached source path (delete, relink, move,
  // or replacement). Artifact-only library changes use the separate
  // library.changed channel and do not evict the viewer's hot path.
  sourcePathCache.clearLibrary(parsed.libraryId);
  evictArtifactPathCache(parsed.libraryId);
  if (parsed.nativeDragPathsChanged === true || parsed.source === "watcher") {
    const visibleDragIds = lastVisibleDragAssetIds.get(parsed.libraryId);
    clearNativeAssetDragCache(parsed.libraryId);
    if (visibleDragIds) {
      lastVisibleDragAssetIds.set(parsed.libraryId, visibleDragIds);
      nativeAssetDragPrimer.scheduleVisible(parsed.libraryId, visibleDragIds);
    }
  }
  embeddingTestIndex?.catchUp(parsed.libraryId);
  embeddingHttpIndex?.catchUp(parsed.libraryId);
  pluginActivationCoordinator?.fanOutDomainEvent(createPluginDomainEvent({
    kind: 'asset.changed',
    libraryId: parsed.libraryId,
    summary: {
      changedCount: parsed.changedCount,
      missingCount: parsed.missingCount,
      ...(parsed.source === undefined ? {} : { source: parsed.source }),
    },
  }));
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(
    ASSET_CHANGE_CHANNEL,
    parsed,
  );
}

function publishAssetsImported(event: AssetImportedEvent): void {
  const parsed = parseAssetImportedEvent(event);
  const domainEvent = createPluginDomainEvent({
    kind: 'asset.imported',
    libraryId: parsed.libraryId,
    summary: {
      assetIds: parsed.assetIds,
      source: parsed.source,
      ...(parsed.targetFolderId === undefined ? {} : { targetFolderId: parsed.targetFolderId }),
    },
  });
  pluginActivationCoordinator?.fanOutDomainEvent(domainEvent);
}

function publishLibraryChanged(event: LibraryChangedEvent): void {
  const parsed = parseLibraryChangedEvent(event);
  // `library.changed` is also emitted for immutable derived-artifact writes.
  // Advancing the Main-side path-cache generation here races a thumbnail
  // response that is already resolving: the path lookup returns a valid new
  // artifact, but the generation check rejects it as stale. The Renderer then
  // sees a transient protocol failure and permanently replaces the image with
  // its broken-file fallback. Asset/source mutations use asset.changed and
  // explicitly clear this cache; close/reopen paths clear it as well.
  pluginActivationCoordinator?.fanOutDomainEvent(createPluginDomainEvent({
    kind: 'library.changed',
    libraryId: parsed.libraryId,
    summary: {
      changeSequence: parsed.changeSequence,
    },
  }));
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(
    LIBRARY_CHANGED_CHANNEL,
    parsed,
  );
}

function publishExtensionSaveCompleted(
  windowId: number | null,
  event: ExtensionSaveCompletedEvent,
): void {
  const target =
    windowId === null
      ? mainWindow
      : BrowserWindow.getAllWindows().find((window) => window.id === windowId);
  if (!target || target.isDestroyed()) return;
  target.webContents.send(
    EXTENSION_SAVE_COMPLETED_CHANNEL,
    parseExtensionSaveCompletedEvent(event),
  );
}

function publishProgress(event: ProgressEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(PROGRESS_CHANNEL, event);
}

function publishAiProgress(event: AiProgressEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(AI_PROGRESS_CHANNEL, parseAiProgressEvent(event));
}

function publishAiCompleted(event: AiAnalysisCompletedEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(
    AI_COMPLETED_CHANNEL,
    parseAiAnalysisCompletedEvent(event),
  );
}

function publishAiCleared(event: AiContentClearedEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(
    AI_CLEARED_CHANNEL,
    parseAiContentClearedEvent(event),
  );
}

async function enqueueAutoAnalyzeAfterImport(
  libraryId: string,
  importedAssetIds: string[],
  folderId?: string,
): Promise<void> {
  try {
    const resolved = await resolveLibraryAiConfig(libraryId);
    const config = resolved.effective;
    if (!config.autoAnalyzeEnabled || !config.hasKey || !config.apiFormat) return;
    if ((importedAssetIds.length === 0 && !folderId) || !workerClient) return;

    const result = await workerClient.request({
      type: "ai.enqueue-analysis",
      libraryId,
      ...(importedAssetIds.length > 0 ? { assetIds: importedAssetIds } : {}),
      ...(folderId ? { folderId } : {}),
    });
    if (result.ok && result.type === "ai.jobs.enqueued") {
      logger?.info(
        "auto-analyze",
        `Enqueued ${result.enqueued} AI analysis jobs after import.`,
      );
      await processAiQueue(libraryId);
    }
  } catch (error) {
    logger?.error("auto-analyze", error);
    // Non-blocking: import succeeded regardless of AI enqueue failure.
  }
}

async function processAiQueue(libraryId: string): Promise<void> {
  try {
    const config = loadAiConfig();
    aiQueueScheduler.setRetryPolicy(config.reliabilitySettings);
    await aiQueueScheduler.trigger(libraryId);
  } catch (error) {
    logger?.error("ai.queue.config", error, { libraryId });
  }
}

/** Global menu preference: linked-folder assets with a missing source stay listed. */
let showMissingLinkedFiles = true;

/** Shared post-open hook for dialog opens and startup recent-library restore. */
function pluginThumbnailExtensionsFor(libraryId: string): string[] {
  const extensions = new Set<string>();
  for (const provider of pluginActivationCoordinator?.listActiveProviders(libraryId) ?? []) {
    if (provider.kind !== 'thumbnail') continue;
    for (const raw of provider.extensions ?? []) {
      const extension = raw.replace(/^\./u, '').toLowerCase();
      if (/^[a-z0-9][a-z0-9+_-]*$/u.test(extension)) extensions.add(extension);
    }
  }
  return [...extensions];
}

async function syncPluginThumbnailExtensions(): Promise<void> {
  const client = workerClient;
  if (!client) return;
  const listed = await client.request({ type: 'library.list' });
  if (!listed.ok || listed.type !== 'library.list') return;
  for (const library of listed.libraries) {
    client.publishPluginThumbnailExtensions(
      library.libraryId,
      pluginThumbnailExtensionsFor(library.libraryId),
    );
  }
}

async function notifyLibraryOpenedSideEffects(input: {
  libraryId: string;
  libraryDirectory: string;
}): Promise<void> {
  await refreshLibraryAiSettingsCache(input.libraryId).catch(() => undefined);
  void processAiQueue(input.libraryId);
  try {
    await pluginActivationCoordinator?.onLibraryOpened({
      libraryId: input.libraryId,
      libraryDirectory: input.libraryDirectory,
    });
  } catch (error) {
    logger?.error("plugin.activation.library-opened", error, {
      libraryId: input.libraryId,
    });
  }
  // Global plugin activation uses an internal pseudo-library. Once the real
  // library is open, tick only jobs explicitly enqueued or retried in this
  // application session; interrupted rows are never auto-recovered.
  pluginJobScheduler?.tick(input.libraryId);
  await syncPluginThumbnailExtensions();
  workerClient?.publishShowMissingLinkedFiles(showMissingLinkedFiles);
}

async function processAiQueueBatch(
  libraryId: string,
  maxJobs: number,
): Promise<{ processed: number; requeued: number }> {
  let resolved: Awaited<ReturnType<typeof resolveLibraryAiConfig>>;
  try {
    resolved = await resolveLibraryAiConfig(libraryId);
  } catch (error) {
    logger?.error("ai.queue.config", error, { libraryId });
    return { processed: 0, requeued: 0 };
  }
  const config = resolved.effective;
  if (resolved.bindingStatus === "missing_profile") {
    return { processed: 0, requeued: 0 };
  }
  const activeProfile = config.profiles.find(
    (profile) => profile.id === resolved.resolvedProfileId,
  );
  const legacyFallbackAvailable = !activeProfile
    && resolved.resolvedProfileId === null
    && !hasCompletedAiProfileMigration()
    && Boolean(config.apiFormat);
  if (!config.hasKey || !workerClient || (!activeProfile && !legacyFallbackAvailable)) {
    return { processed: 0, requeued: 0 };
  }
  try {
    const baseProfile = activeProfile ?? legacyAiConnectionProfile({
      apiFormat: config.apiFormat,
      model: config.model,
      baseUrl: config.baseUrl,
    });
    const profile = {
      ...baseProfile,
      model: config.model || baseProfile.model,
    };
    const apiKey = activeProfile
      ? getDecryptedProfileApiKey(activeProfile.id)
      : getDecryptedApiKey();
    const connection = captureAiConnectionSnapshot(profile, apiKey);
    // Keep each Worker admission bounded. A 32-job batch with 16 external
    // waits used to be one long scheduler request; slice it into short
    // continuations so claim/commit ownership is reacquired between waves.
    const sliceSize = Math.max(1, Math.min(config.concurrencyLimit, 8));
    let processed = 0;
    let requeued = 0;
    while (processed < maxJobs) {
      const requested = Math.min(sliceSize, maxJobs - processed);
      const result = await workerClient.request({
        type: "ai.process-queue",
        libraryId,
        apiFormat: connection.apiFormat,
        model: connection.model,
        apiKey: connection.apiKey,
        ...(connection.baseUrl.trim() ? { baseUrl: connection.baseUrl.trim() } : {}),
        enabledFields: {
          description: config.descriptionEnabled,
          tags: config.tagEnabled,
          rating: config.ratingEnabled,
        },
        analysisSettings: toWireAiAnalysisSettings(config.analysisSettings),
        languages: config.languages,
        concurrencyLimit: config.concurrencyLimit,
        maxAnalysisImageEdgePx: config.maxAnalysisImageEdgePx,
        requestTimeoutMs: config.reliabilitySettings.requestTimeoutMs,
        maxAttempts: config.reliabilitySettings.maxAttempts,
        maxJobs: requested,
      });
      if (!result.ok) {
        logger?.error(
          "ai.queue.process",
          new Error(`Worker rejected AI queue batch: ${result.error.code}`),
        );
        break;
      }
      if (result.type !== "ai.jobs.processed") {
        logger?.error(
          "ai.queue.process",
          new Error(`Unexpected AI queue result: ${result.type}`),
        );
        break;
      }
      processed += result.processed;
      requeued += result.requeued;
      if (result.requeued > 0 || result.processed < requested) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return { processed, requeued };
  } catch (error) {
    logger?.error("ai.queue.process", error);
    return { processed: 0, requeued: 0 };
  }
}

function createNativeDialogHost(): NativeDialogHost {
  return {
    getLocale: () => appLocale,
    getMainWindow: () => mainWindow ?? null,
    isE2e: () => !app.isPackaged && process.env.SERPENT_E2E === "1",
  };
}

async function selectAutomationScriptToOpen(): Promise<string | undefined> {
  return selectOpenFile(
    createNativeDialogHost(),
    'openAutomationScript',
    process.env.SERPENT_E2E_OPEN_AUTOMATION_SCRIPT,
    [{ name: 'Serpent scripts', extensions: ['serpent.js', 'serpent.ts'] }],
  );
}

async function selectAutomationScriptToSave(): Promise<string | undefined> {
  return selectSavePath(
    createNativeDialogHost(),
    'saveAutomationScript',
    process.env.SERPENT_E2E_SAVE_AUTOMATION_SCRIPT,
    {
      defaultPath: 'Untitled.serpent.ts',
      filters: [{ name: 'Serpent scripts', extensions: ['serpent.js', 'serpent.ts'] }],
    },
  );
}

async function selectImportSources(
  sourceKind: "files" | "folder",
): Promise<string[] | undefined> {
  return selectImportSourcesDialog(createNativeDialogHost(), sourceKind);
}

async function selectDirectory(
  dialogId: "createLibrary" | "openLibrary",
): Promise<string | undefined> {
  return selectLibraryDirectory(createNativeDialogHost(), dialogId);
}

async function selectPluginPackageForInstall(
  sourceKind: "zip" | "folder",
): Promise<string | undefined> {
  return selectPluginPackage(
    createNativeDialogHost(),
    sourceKind,
    process.env.SERPENT_E2E_PLUGIN_PACKAGE,
  );
}

let cachedSyncDeviceId: string | undefined;

/** Serpent-xffq：每台设备的稳定同步身份（userData 持久化，非敏感）。 */
function syncDeviceId(): string {
  if (cachedSyncDeviceId) return cachedSyncDeviceId;
  const file = path.join(app.getPath('userData'), 'sync-device.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as { deviceId?: string };
    if (typeof parsed.deviceId === 'string' && parsed.deviceId.length > 0) {
      cachedSyncDeviceId = parsed.deviceId;
      return parsed.deviceId;
    }
  } catch {
    // 首次运行。
  }
  const deviceId = randomUUID();
  try {
    writeFileSync(file, JSON.stringify({ deviceId }), 'utf-8');
  } catch {
    // 写入失败仍返回本次进程内稳定 ID。
  }
  cachedSyncDeviceId = deviceId;
  return deviceId;
}

async function commandFor(
  request: RendererRequest,
  callbacks?: {
    onBillfishSourceSelected?: () => void;
  },
): Promise<WorkerCommand | undefined> {
  switch (request.type) {
    case "library.create.request":
    case "library.open.request":
    case "library.recovery-report.request":
    case "library.inspect-eagle.request":
    case "library.inspect-billfish.request":
    case "library.inspect-eagle.cancel.request":
    case "library.inspect-billfish.cancel.request":
    case "library.open-eagle.request":
    case "library.open-billfish.request":
    case "library.close.request":
    case "library.rename.request":
    case "library.delete-from-disk.request":
    case "library.list.request":
    case "history.status.request":
    case "history.undo.request":
    case "history.redo.request":
    case "library.list-recent.request":
    case "library.open-recent.request":
    case "library.forget-recent.request":
    case "library.relink-recent.request":
    case "library.open-cancel.request":
    case "library.choose-path.request":
    case "library.choose-create-location.request": {
      return executeLibraryMainCommand(request, {
        selectDirectory,
        createNativeDialogHost,
        cleanupExternalSource,
        getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
        setPendingEagleOpenSourcePath: (value) => { pendingEagleOpenSourcePath = value; },
        getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
        setPendingBillfishOpenSourcePath: (value) => { pendingBillfishOpenSourcePath = value; },
        materializeSelectedExternalLibrary,
        rememberExternalSource,
      }, callbacks);
    }
    case "folder.create.request":
    case "folder.rename.request":
    case "appearance.set.request":
    case "folder.cover.set.request":
    case "folder.cover.clear.request":
    case "folder.cover.set-asset.request":
    case "folder.list.request":
    case "folder.browse-entries.request":
    case "folder.filtered-counts.request":
    case "folder.entries-request":
    case "folder.indexed-bytes.request":
    case "folder.find-duplicates.request":
    case "folder.trash.request":
    case "selection.trash.request":
    case "folder.delete-from-disk.request":
    case "linked-folder.remove.request":
    case "linked-folder.delete-subtree.request":
    case "linked-folder.create-directory.request":
    case "linked-folder.rename-directory.request":
    case "folder.open-in-file-manager.request":
    case "folder.open-with.request":
    case "folder.copy-path.request":
    case "folder.copy.request":
    case "folder.paste.request":
    case "folder.clone.request":
    case "folder.move.request": {
      return executeFolderMainCommand(request, { createNativeDialogHost });
    }
    case "asset.list.request": {
      return executeAssetQueryMainCommand(request);
    }
    case "asset.import-files.request":
    case "asset.import-folder.request":
    case "asset.import-eagle.request":
    case "asset.import-billfish.request":
    case "asset.import.space-resolve.request":
    case "asset.import.undo.request":
    case "asset.import-drop.request":
    case "asset.resolve-dropped-paths.request":
    case "asset.import-sequence.confirm":
    case "asset.import-drop-invalid.report":
    case "asset.import-web.request":
    case "asset.import-web-invalid.report":
    case "asset.import-clipboard.request":
    case "asset.import.resolve":
    case "asset.import.skip-source-failure":
    case "asset.import.abandon":
    case "asset.refresh.request":
    case "asset.import-linked.request": {
      return executeAssetIngestionMainCommand(request, {
        selectImportSources,
        createNativeDialogHost,
        materializeSelectedExternalLibrary,
        rememberExternalSource,
        fallbackDirectoryForLibraryId,
        isUnpackagedE2e: () => !app.isPackaged && process.env.SERPENT_E2E === "1",
      });
    }
    case "linked-folder.list.request":
    case "linked-folder.relink.request":
    case "linked-folder.relink-batch.apply.request":
    case "linked-folder.rules.get.request":
    case "linked-folder.rules.set.request": {
      return executeLinkedFolderMainCommand(request, {
        createNativeDialogHost,
      });
    }
    case "ignore.list.request":
    case "ignore.gitignore.get.request":
    case "ignore.gitignore.preview.request":
    case "ignore.gitignore.set.request":
    case "ignore.set.request": {
      return executeIgnoreMainCommand(request);
    }
    case "linked-folder.assets.copy.request":
    case "linked-folder.convert.request":
    case "linked-folder.move-managed.request": {
      return executeLinkedFolderMainCommand(request, {
        createNativeDialogHost,
      });
    }
    case "tag.list.request":
    case "tag.create.request":
    case "tag.rename.request":
    case "tag.delete.request":
    case "tag.delete-many.request":
    case "tag.merge.request":
    case "tag.cooccurrence.request":
    case "tag.assign.request":
    case "tag.remove.request": {
      return executeTagMainCommand(request);
    }
    case "collection.list.request":
    case "collection.create.request":
    case "collection.update.request":
    case "collection.reorder.request":
    case "collection.delete.request":
    case "collection.assets.add.request":
    case "collection.assets.remove.request":
    case "collection.assets.reorder.request":
    case "collection.assets.list.request":
    case "collection.assets.memberships.request": {
      return executeCollectionMainCommand(request);
    }
    case "asset.metadata.get.request":
    case "asset.extracted-metadata.get.request":
    case "asset.color-space.set.request":
    case "asset.metadata.set.request":
    case "asset.metadata.backfill.request":
    case "asset.rating.set.request":
    case "asset.search.request": {
      return executeAssetQueryMainCommand(request);
    }
    case "browse.session.open.request":
    case "browse.session.page.request":
    case "browse.session.ids.request":
    case "browse.session.close.request":
    case "library.navigation-summary.request":
    case "ai.search-plan.request": {
      return executeBrowseSessionMainCommand(request);
    }
    case "smart-collection.list.request":
    case "smart-collection.create.request":
    case "smart-collection.update.request":
    case "smart-collection.delete.request":
    case "smart-collection.execute.request": {
      return executeSmartCollectionMainCommand(request);
    }
    case "asset.trash.request":
    case "asset.sequence.create.request":
    case "asset.sequence.dissolve.request":
    case "asset.sequence.dissolve-batch.request":
    case "asset.sequence.set-fps.request":
    case "asset.restore.request":
    case "asset.restore-preview.request":
    case "asset.move.request":
    case "asset.move-undo.request":
    case "asset.copy.request":
    case "asset.copy-undo.request":
    case "asset.rename-file.request":
    case "asset.zip.list.request":
    case "asset.zip.read-entry.request":
    case "asset.text.read.request":
    case "asset.text.save.request":
    case "asset.delete-permanent.request":
    case "asset.delete-from-disk.request":
    case "trash.list.request":
    case "trash.list-folders.request":
    case "trash.restore-folder.request":
    case "trash.purge.request":
    case "asset.delete-linked.request":
    case "asset.relink.request":
    case "asset.relink-batch.preview-at-root.request":
    case "asset.relink-batch.request":
    case "asset.relink-batch.apply.request":
    case "linked-folder.relink-batch.preview.request":
    case "asset.relink-batch.cancel.request": {
      return executeAssetMutationMainCommand(request, {
        createNativeDialogHost,
        consumeRelinkPreview: (libraryId, previewId) =>
          pendingRelinkPreviews.consume(libraryId, previewId),
      });
    }
    case "library.export.request":
    case "library.export.cancel.request":
    case "library.import.request":
    case "library.import-zip.request":
    case "library.import.cancel.request":
    case "asset.delete-cancel.request":
    case "library.import.copy.request":
    case "library.import.open-in-place.request": {
      return executeLibraryTransferMainCommand(request, {
        createNativeDialogHost,
        downloadsPath: () => app.getPath("downloads"),
        pendingImportSources,
      });
    }
    case "ai.config.get.request":
    case "ai.config.set.request":
    case "ai.library-config.get.request":
    case "ai.library-config.set.request":
    case "ai.profiles.save.request":
    case "ai.profiles.activate.request":
    case "ai.profiles.delete.request":
    case "ai.list-models.request":
    case "ai.test-connection.request":
    case "ai.clear-content.request": {
      return executeAiMainCommand(request, {
        loadAiConfig,
        getDecryptedApiKey,
        loadAiConfigForLibrary: loadAiConfigForLibrarySync,
        getDecryptedApiKeyForLibrary: getDecryptedApiKeyForLibrarySync,
      });
    }
    case "media.job-summary.request":
    case "media.set-audio-preview-preference.request":
    case "asset.rotate-image-content.request":
    case "media.list-jobs.request":
    case "plugin.list-jobs.request":
    case "media.pause-jobs.request":
    case "media.resume-jobs.request":
    case "media.cancel-jobs.request":
    case "media.retry-jobs.request": {
      return executeMediaJobMainCommand(request);
    }
    case "ai.pause-jobs.request":
    case "ai.resume-jobs.request":
    case "ai.cancel-jobs.request":
    case "ai.retry-jobs.request":
    case "ai.status.request":
    case "ai.pending-assets.request":
    case "asset.analyze.request":
    case "assets.analyze.request":
    case "ai.content.get.request": {
      return executeAiMainCommand(request, {
        loadAiConfig,
        getDecryptedApiKey,
        loadAiConfigForLibrary: loadAiConfigForLibrarySync,
        getDecryptedApiKeyForLibrary: getDecryptedApiKeyForLibrarySync,
      });
    }
    case "asset.thumbnail.request":
    case "asset.thumbnail.visible-window.request": {
      return executeMediaPathMainCommand(request);
    }
    case "sync.asset-card-status.request":
    case "sync.probe.request":
    case "sync.preview.request":
    case "sync.run.request":
    case "sync.list-remote-libraries.request":
    case "sync.open-remote-library.request":
    case "sync.cancel-open-remote-library.request": {
      return executeSyncMainCommand(request, {
        resolveSyncServerCredentials,
        syncDeviceId,
        createNativeDialogHost,
      });
    }
    case "model.resolve-companions.request":
    case "model.convert-fbx.request":
    case "asset.preview.request":
    case "asset.close-preview.request":
    case "asset.preview-error.report":
    case "asset.recovery-probe.request":
    case "asset.open-external.request":
    case "asset.open-with.request":
    case "asset.reveal-in-folder.request":
    case "asset.copy-file-path.request":
    case "asset.copy-files.request":
    case "asset.retry-artifact.request": {
      return executeMediaPathMainCommand(request);
    }
    case 'asset.clipboard-state.request':
      // Clipboard state is resolved in Main before commandFor dispatch.
      return undefined;
    case "sync.servers.list.request":
    case "sync.servers.upsert.request":
    case "sync.servers.delete.request":
    case "sync.library.binding.save.request":
    case "sync.library.binding.get.request":
    case "sync.preflight-open-remote-library.request": {
      return executeSyncMainCommand(request, {
        resolveSyncServerCredentials,
        syncDeviceId,
        createNativeDialogHost,
      });
    }
    case "embedding.models.list.request":
    case "embedding.models.upsert.request":
    case "embedding.models.delete.request":
    case "embedding.models.set-default.request":
    case "embedding.services.list.request":
    case "embedding.services.save.request":
    case "embedding.services.delete.request":
    case "embedding.services.probe.request":
    case "embedding.services.grant.request":
    case "embedding.binding.get.request":
    case "embedding.binding.save.request":
    case "embedding.install.status.request":
    case "embedding.install.start.request":
    case "embedding.install.delete.request":
    case "embedding.index.status.request":
    case "embedding.search.request":
    case "embedding.similar.request":
      return undefined;
    case "online.asset.create.request":
      return { ...request, type: "online.asset.create" };
    case "online.asset.read.request":
      return { ...request, type: "online.asset.read" };
    case "online.asset.update.request":
      return { ...request, type: "online.asset.update" };
    case "online.asset.refresh.request":
      return { ...request, type: "online.asset.refresh" };
    case "online.asset.download-video.request":
      return { ...request, type: "online.asset.download-video" };
    case "online.asset.save-frame.request":
      return { ...request, type: "online.asset.save-frame" };
    case "online.asset.set-cover.request": {
      if (request.imageBase64) {
        return {
          type: "online.asset.set-cover",
          libraryId: request.libraryId,
          assetId: request.assetId,
          imageBase64: request.imageBase64,
          ...(request.mimeType ? { mimeType: request.mimeType } : {}),
        };
      }
      if (!request.webContentsId) {
        throw new Error("Screenshot capture requires either image data or a webview target.");
      }
      const target = webContents.fromId(request.webContentsId);
      if (!target || target.isDestroyed() || target.getType() !== "webview") {
        throw new Error("Target webview is unavailable for screenshot capture.");
      }
      const captured = await target.capturePage();
      if (captured.isEmpty()) {
        throw new Error("Captured webpage screenshot is empty.");
      }
      const jpeg = captured.toJPEG(90);
      if (jpeg.byteLength === 0) {
        throw new Error("Captured webpage screenshot is empty.");
      }
      return {
        type: "online.asset.set-cover",
        libraryId: request.libraryId,
        assetId: request.assetId,
        imageBase64: jpeg.toString("base64"),
        mimeType: "image/jpeg",
      };
    }
    default:
      return assertNever(request);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled Renderer request: ${String(value)}`);
}

/**
 * Per-request Main-side trace for library lifecycle requests.
 *
 * A switch that stops printing Renderer stage markers, never reaches the
 * Worker and logs no error is otherwise unattributable: Main's own dispatch
 * point has to say whether the request was even handled. Opt-in per measurement
 * (SERPENT_E2E_LIBRARY_TRACE=1) so ordinary E2E runs do not gain log volume.
 */
function libraryRequestTraceEnabled(): boolean {
  return process.env.SERPENT_E2E === "1"
    && process.env.SERPENT_E2E_LIBRARY_TRACE === "1";
}

async function handleLibraryRequest(
  input: unknown,
  options: { consumerId: string },
): Promise<RendererResult> {
  if (libraryRequestTraceEnabled()) {
    logger?.info("diag.library-request.enter", "Library request entered Main.", {
      requestType: (input as { type?: unknown } | null)?.type,
    });
  }
  let operation: "create" | "open" | "import" | "open-eagle" | "open-billfish" | undefined;
  let lifecyclePublished = false;
  let clipboardStageDirectory: string | undefined;
  let pastedAssetClipboardSnapshot: FileClipboardSnapshot | undefined;
  let pastedFileClipboardMoveSnapshot: FileClipboardSnapshot | undefined;
  let command: WorkerCommand | undefined;
  let retainExternalSource = false;
  let deleteFromDiskLibraryId: string | undefined;
  let relinkPreviewContext:
    | { libraryId: string; previewId: string }
    | undefined;
  let previousLibraryPaths: string[] = [];
  let openCancellation: ActiveLibraryOpenCancellation | undefined;
  let navigationTrace: {
    navigationId: string;
    rendererStartedAtEpochMs?: number;
    mainEnteredAt: number;
    workerReturnedAt?: number;
  } | undefined;
  const navigationTraceEnabled =
    process.env.SERPENT_NAVIGATION_TRACE === "1" || libraryRequestTraceEnabled();
  const logNavigationStage = (
    stage: string,
    fields: Record<string, unknown> = {},
  ): void => {
    if (!navigationTraceEnabled || !navigationTrace) return;
    logger?.info("performance.navigation", "Browse navigation performance stage.", {
      navigationId: navigationTrace.navigationId,
      stage,
      ...fields,
    });
  };
  try {
    const request = parseRendererRequest(input);
    if (request.type === "asset.thumbnail.visible-window.request") {
      lastVisibleDragAssetIds.set(request.libraryId, [...request.assetIds]);
      nativeAssetDragPrimer.scheduleVisible(request.libraryId, request.assetIds);
    } else if (request.type === "browse.session.open.request"
      || request.type === "browse.session.page.request") {
      lastVisibleDragAssetIds.delete(request.libraryId);
      nativeAssetDragPrimer.cancelScheduledVisible(request.libraryId);
    }
    if (request.type === "browse.session.open.request" && request.navigationId) {
      navigationTrace = {
        navigationId: request.navigationId,
        ...(request.navigationStartedAtEpochMs === undefined
          ? {}
          : { rendererStartedAtEpochMs: request.navigationStartedAtEpochMs }),
        mainEnteredAt: performance.now(),
      };
      logNavigationStage("main-enter", {
        ...(navigationTrace.rendererStartedAtEpochMs === undefined
          ? {}
          : { rendererToMainMs: Math.max(0, Date.now() - navigationTrace.rendererStartedAtEpochMs) }),
      });
    }

    const libraryOwnedResult = await tryHandleLibraryOwnedRequest(request, {
      getActiveLibraryOpenCancellation: () => activeLibraryOpenCancellation,
      logInfo: (scope, message) => {
        logger?.info(scope, message);
      },
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
      selectDirectory,
      recentLibraryPath,
      readRecentLibraryEntries,
      removeRecentLibrary,
      refreshApplicationMenuRecentLibraries,
      cleanupExternalSource,
      getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
      setPendingEagleOpenSourcePath: (value) => { pendingEagleOpenSourcePath = value; },
      getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
      setPendingBillfishOpenSourcePath: (value) => { pendingBillfishOpenSourcePath = value; },
    });
    if (libraryOwnedResult) return libraryOwnedResult;
    openCancellation = isLibraryOpenRequest(request)
      ? { cancelled: false }
      : undefined;
    if (openCancellation) activeLibraryOpenCancellation = openCancellation;

    if (criticalRendererRequest(request)) {
      logger?.info(
        'critical-confirmation.route',
        'Routing a renderer request through the critical confirmation window.',
        { requestType: request.type },
      );
      if (!(await confirmCriticalRendererRequest(request))) return cancelled();
    }

    const deleteFromDiskLibraryIdFromRequest = maybeBeginLibraryDeleteFromDisk(request, {
      beginFence: beginLibraryDeleteMediaFence,
      clearNativeAssetDragCache,
    });
    if (deleteFromDiskLibraryIdFromRequest) {
      deleteFromDiskLibraryId = deleteFromDiskLibraryIdFromRequest;
    }

    const ingestionOwnedResult = await tryHandleIngestionOwnedRequest(request, {
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
    });
    if (ingestionOwnedResult) return ingestionOwnedResult;

    // Serpent-xffq: 同步服务器与库绑定是 Main 本地配置（凭据经 safeStorage）。
    const syncOwnedResult = await tryHandleSyncOwnedRequest(request, {
      readSyncServers,
      writeSyncServers,
      readSyncBindings,
      writeSyncBindings,
      encryptPassword: (password) =>
        safeStorage.encryptString(password).toString("base64"),
      pickOpenSyncLibraryParent: async () =>
        (await selectOpenDirectory(
          createNativeDialogHost(),
          "openSyncLibraryDestination",
          process.env.SERPENT_E2E_OPEN_SYNC_LIBRARY_PARENT,
          { createDirectory: true },
        )) ?? null,
      syncNow: (libraryId) => {
        const manual = manualSyncRuns.get(libraryId);
        if (manual) {
          const binding = readSyncBindings()[libraryId];
          // The in-flight manual run already covers this binding. A rebind to
          // another remote still needs one run after the manual one finishes.
          if (bindingNeedsRunAfterManual(binding, manual)) {
            syncAutoScheduler?.syncNow(libraryId);
          } else {
            manual.savedBindingDuringRun = true;
          }
          return;
        }
        syncAutoScheduler?.syncNow(libraryId);
      },
    });
    if (syncOwnedResult) {
      if (request.type === "sync.run.request" && syncOwnedResult.ok) {
        libraryAiSettingsCache.delete(request.libraryId);
      }
      return syncOwnedResult;
    }

    const embeddingModelResult = await tryHandleEmbeddingModelRequest(request, {
      readCatalog: readEmbeddingModels,
      writeCatalog: writeEmbeddingModels,
      readServices: readEmbeddingServices,
      writeServices: writeEmbeddingServices,
      serviceCredentials: {
        has: (id) => existsSync(embeddingServiceKeyPath(id)),
        read: readEmbeddingServiceKey,
        write: writeEmbeddingServiceKey,
        delete: deleteEmbeddingServiceKey,
      },
      userDataPath: () => app.getPath("userData"),
      homePath: () => app.getPath("home"),
      readBindings: readEmbeddingBindings,
      writeBindings: writeEmbeddingBindings,
      embeddingIndex: embeddingIndex(),
      embeddingHttpIndex: embeddingHttp(),
      fetchImpl: ensureNetworkService().fetch,
      stopGemmaIndex: () => { void embeddingTestIndex?.close(); },
      stopHttpIndex: async () => { await embeddingHttpIndex?.close(); },
      onInstallProgress: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(EMBEDDING_INSTALL_PROGRESS_CHANNEL, event);
        }
      },
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
    });
    if (embeddingModelResult) return embeddingModelResult;

    const aiOwnedResult = await tryHandleAiOwnedRequest(request, {
      loadAiConfig,
      getDecryptedApiKey,
      getDecryptedProfileApiKey,
      resolveLibraryAiConfig,
      saveLibraryAiSettings,
      saveAiConfig,
      saveConnectionProfile: saveAiConnectionProfile,
      activateConnectionProfile: activateAiConnectionProfile,
      deleteConnectionProfile: deleteAiConnectionProfile,
      workerAvailable: () => workerClient?.available ?? false,
      requestWorker: (command) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(command);
      },
      processAiQueue,
      fetchImpl: ensureNetworkService().fetch,
      logInfo: (scope, message, context) => {
        logger?.info(scope, message, context);
      },
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
    });
    if (aiOwnedResult) return aiOwnedResult;

    const previewOwnedResult = await tryHandlePreviewOwnedRequest(request, {
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
    });
    if (previewOwnedResult) return previewOwnedResult;

    const relinkOwnedResult = await tryHandleRelinkOwnedRequest(request, {
      cancelRelinkPreview: (libraryId, previewId) => {
        pendingRelinkPreviews.cancel(libraryId, previewId);
      },
      selectRelinkBaseDirectory: () =>
        selectOpenDirectory(
          createNativeDialogHost(),
          "relinkFolder",
          process.env.SERPENT_E2E_LINKED_NEW_ROOT,
        ),
    });
    if (relinkOwnedResult) return relinkOwnedResult;

    const openRecent = tryBuildOpenRecentCommand(request, {
      getActiveLibraryOpenCancellation: () => activeLibraryOpenCancellation,
      logInfo: (scope, message) => {
        logger?.info(scope, message);
      },
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
      selectDirectory,
      recentLibraryPath,
      readRecentLibraryEntries,
      removeRecentLibrary,
      refreshApplicationMenuRecentLibraries,
      cleanupExternalSource,
      getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
      setPendingEagleOpenSourcePath: (value) => { pendingEagleOpenSourcePath = value; },
      getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
      setPendingBillfishOpenSourcePath: (value) => { pendingBillfishOpenSourcePath = value; },
    });
    if (openRecent?.kind === "result") return openRecent.result;
    if (openRecent?.kind === "command") {
      command = openRecent.command;
    } else {
      const ingestion = await tryBuildIngestionCommand(request, {
        isUnpackagedE2e: () => !app.isPackaged && process.env.SERPENT_E2E === "1",
        e2eEnv: (name) => process.env[name],
        workerAvailable: () => workerClient?.available ?? false,
        requestWorker: (workerCommand) => {
          if (!workerClient) throw new Error("Library Worker is unavailable.");
          return workerClient.request(workerCommand);
        },
        logInfo: (scope, message, context) => {
          logger?.info(scope, message, context);
        },
        logError: (scope, error, context) => {
          logger?.error(scope, error, context);
        },
        getPendingSequenceOffer: (offerId) => pendingImageSequenceOffers.get(offerId),
        deletePendingSequenceOffer: (offerId) => {
          pendingImageSequenceOffers.delete(offerId);
        },
        setPendingSequenceNextIndex: (offerId, nextSequenceIndex) => {
          const pending = pendingImageSequenceOffers.get(offerId);
          if (pending) pending.nextSequenceIndex = nextSequenceIndex;
        },
        tempPath: () => app.getPath("temp"),
        now: () => new Date(),
        createImageFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
        readFileBuffer: (filePath) => readFileSync(filePath),
        clipboardImageDeps: {
          readImage: () => clipboard.readImage(),
          readBuffer: (format) => clipboard.readBuffer(format),
          readHTML: () => clipboard.readHTML(),
          createFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
        },
        clipboardAvailableFormats: () => clipboard.availableFormats(),
        readClipboardFilePaths: () => readFilePathsFromClipboard(createFileClipboardDeps()),
        readFileClipboard: () => readFileClipboard(createFileClipboardDeps()),
        readClipboardSequence: readWin32ClipboardSequenceNumber,
        onCutPasteCompleted: (snapshot, assetIds, folderIds) => completeInternalClipboardMove(snapshot, assetIds, folderIds, {
          read: () => readFileClipboard(createFileClipboardDeps()), clear: () => clipboard.clear(),
        }),
      });
      if (ingestion?.kind === "result") return ingestion.result;
      if (ingestion?.kind === "command") {
        command = ingestion.command;
        clipboardStageDirectory = ingestion.clipboardStageDirectory;
        pastedAssetClipboardSnapshot = ingestion.assetClipboardSnapshot;
        pastedFileClipboardMoveSnapshot = ingestion.fileClipboardMoveSnapshot;
      } else {
        command = await commandFor(
          request,
          request.type === "library.inspect-billfish.request"
            ? {
                onBillfishSourceSelected: () => {
                  operation = "open-billfish";
                  lifecyclePublished = true;
                  publishLifecycle({
                    type: "library.opening",
                    operation: "open-billfish",
                  });
                },
              }
            : undefined,
        );
      }
    }
    if (!command || openCancellation?.cancelled) return cancelled();
    const sequenceProbe = await maybeProbeImportSequences(request, command, {
      isUnpackagedE2e: () => !app.isPackaged && process.env.SERPENT_E2E === "1",
      workerAvailable: () => workerClient?.available ?? false,
      requestWorker: (workerCommand) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(workerCommand);
      },
      rememberSequenceOffer: rememberImageSequenceOffer,
    });
    if (sequenceProbe?.kind === "result") return sequenceProbe.result;
    if (sequenceProbe?.kind === "command") command = sequenceProbe.command;
    relinkPreviewContext = maybeRememberRelinkPreview(
      request,
      command,
      (libraryId, newRootPath) => pendingRelinkPreviews.create(libraryId, newRootPath),
    );
    if (!workerClient) throw new Error("Library Worker is unavailable.");
    const lifecycle = await prepareLibraryLifecycle(command, {
      operation,
      lifecyclePublished,
    }, {
      closeOpenLibrariesBeforeReplacement,
      publishOpening: (nextOperation) => {
        publishLifecycle({ type: "library.opening", operation: nextOperation });
      },
    });
    if (lifecycle.kind === "result") return lifecycle.result;
    command = lifecycle.command;
    operation = lifecycle.operation;
    previousLibraryPaths = lifecycle.previousLibraryPaths;
    if (lifecycle.clearPendingEagle) pendingEagleOpenSourcePath = undefined;
    if (lifecycle.clearPendingBillfish) pendingBillfishOpenSourcePath = undefined;

    await maybeDelayE2eTrash(command, {
      isUnpackagedE2e: () => !app.isPackaged && process.env.SERPENT_E2E === "1",
      env: (name) => process.env[name],
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });

    // 测试连接（sync.probe）：单次超时后自动重试，最大重试后给出提醒
    // （用户决定 2026-08-17；传输数据本身无墙钟超时）。
    const viewerRequest = command.type === "media.get-preview-artifact" ? command : undefined;
    const viewerWorkerStartedAt = VIEWER_TIMING_LOG && viewerRequest !== undefined
      ? performance.now()
      : 0;
    const navigationWorkerStartedAt = navigationTrace ? performance.now() : 0;
    const workerResult = command.type === "sync.probe"
      ? await runSyncProbeWithRetry(command, (probe) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(probe);
      })
      : await (async () => {
        const traceLibraryRequest = libraryRequestTraceEnabled();
        if (traceLibraryRequest) {
          logger?.info(
            "diag.library-request.dispatch",
            "Dispatching the library command to the Worker.",
            { workerCommand: command.type },
          );
        }
        const manualRequest = request.type === "sync.run.request" ? request : undefined;
        const manualLibraryId = manualRequest?.libraryId;
        if (manualLibraryId !== undefined) {
          const active = manualSyncRuns.get(manualLibraryId);
          manualSyncRuns.set(manualLibraryId, {
            count: (active?.count ?? 0) + 1,
            serverId: manualRequest!.serverId,
            directoryName: manualRequest!.directoryName,
            savedBindingDuringRun: active?.savedBindingDuringRun ?? false,
          });
        }
        let result: WorkerResult | undefined;
        try {
          result = await workerClient.request(command, { consumerId: options.consumerId });
        } finally {
          if (manualLibraryId !== undefined) {
            const active = manualSyncRuns.get(manualLibraryId);
            if (active && active.count > 1) {
              manualSyncRuns.set(manualLibraryId, { ...active, count: active.count - 1 });
            } else {
              manualSyncRuns.delete(manualLibraryId);
              syncAutoScheduler?.manualSyncFinished(
                manualLibraryId,
                Boolean(active?.savedBindingDuringRun && (!result || !result.ok)),
              );
            }
          }
        }
        if (traceLibraryRequest) {
          logger?.info(
            "diag.library-request.dispatched",
            "The Worker answered the library command.",
            { workerCommand: command.type, ok: result.ok, resultType: result.ok ? result.type : undefined },
          );
        }
        return result;
      })();
    const clipboardImportId = request.type === 'asset.import.resolve' || request.type === 'asset.import.skip-source-failure' || request.type === 'asset.import.abandon'
      ? request.importId : undefined;
    const fileMoveSnapshot = pastedFileClipboardMoveSnapshot ?? (clipboardImportId ? pendingClipboardMoves.get(clipboardImportId) : undefined);
    if (fileMoveSnapshot && workerResult.ok) {
      if (workerResult.type === 'asset.import.conflicts' || workerResult.type === 'asset.import.source-failure') {
        rememberClipboardMove(workerResult.plan.importId, fileMoveSnapshot);
      } else if (workerResult.type === 'asset.import.completed') {
        completeFileClipboardMove(fileMoveSnapshot, {
          read: () => readFileClipboard(createFileClipboardDeps()),
          exists: existsSync,
          write: (paths) => writeFilePathsToClipboard(paths, createFileClipboardDeps(), 'cut'),
          clear: () => clipboard.clear(),
        });
        if (clipboardImportId) pendingClipboardMoves.delete(clipboardImportId);
      }
    }
    if (request.type === 'asset.import.abandon') pendingClipboardMoves.delete(request.importId);

    if (navigationTrace) {
      navigationTrace.workerReturnedAt = performance.now();
      logNavigationStage("worker-returned", {
        workerRoundTripMs: Math.max(0, navigationTrace.workerReturnedAt - navigationWorkerStartedAt),
        mainElapsedMs: Math.max(0, navigationTrace.workerReturnedAt - navigationTrace.mainEnteredAt),
        ok: workerResult.ok,
        resultType: workerResult.ok ? workerResult.type : undefined,
      });
    }
    if (viewerWorkerStartedAt > 0) {
      logger?.info("viewer.preview-worker-timing", "Preview request resolved.", {
        libraryId: viewerRequest?.libraryId,
        assetId: viewerRequest?.assetId,
        workerMs: Math.round(performance.now() - viewerWorkerStartedAt),
        resultType: workerResult.ok ? workerResult.type : undefined,
        errorCode: workerResult.ok ? undefined : workerResult.error.code,
      });
    }
    const replacementOutcome = await applyLibraryReplacementAfterWorker(workerResult, {
      cancelled: Boolean(openCancellation?.cancelled),
      previousLibraryPaths,
      operation,
    }, {
      closeOpenedLibrary: async (libraryId) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        await workerClient.request({
          type: "library.close",
          libraryId,
        }, { consumerId: options.consumerId });
      },
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      reopenLibrariesAfterFailedReplacement,
      publishLifecycle,
    });
    if (replacementOutcome) return replacementOutcome;

    const externalSource = await applyExternalLibrarySourceCleanup(command, workerResult, {
      cleanupExternalSource,
    });
    retainExternalSource = externalSource.retainExternalSource;

    maybePrimeNativeDrag(request, workerResult, {
      pendingImportLibraries,
      primeImmediately: (libraryId, assetIds, mode) => {
        void nativeAssetDragPrimer.primeImmediately(libraryId, assetIds, mode);
      },
    });

    if (!workerResult.ok && relinkPreviewContext) {
      pendingRelinkPreviews.cancel(
        relinkPreviewContext.libraryId,
        relinkPreviewContext.previewId,
      );
    }

    applyLibraryWorkerSideEffects(request, command, workerResult, {
      rememberOpenedLibrary,
      removeRecentLibrary,
      recentLibraryPath,
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      setPendingEagleOpenSourcePath: (value) => {
        pendingEagleOpenSourcePath = value;
      },
      setPendingBillfishOpenSourcePath: (value) => {
        pendingBillfishOpenSourcePath = value;
      },
      purgePreviewLibrary: (libraryId) => {
        void previewCache?.purgeLibrary(libraryId);
      },
      pendingCleanupPath: pendingLibraryCleanupPath,
      readPendingCleanupAsidePaths,
      writePendingCleanupAsidePaths,
      retryPendingLibraryCleanups: () => {
        void retryPendingLibraryCleanups();
      },
      clearRelinkLibrary: (libraryId) => pendingRelinkPreviews.clearLibrary(libraryId),
      clearSourcePathLibrary: (libraryId) => {
        sourcePathCache.clearLibrary(libraryId);
        libraryAiSettingsCache.delete(libraryId);
      },
      clearArtifactPathCache,
      cancelArtifactPathBatches,
      clearPendingImportsForLibrary: (libraryId) => {
        for (const [importId, pendingLibraryId] of pendingImportLibraries) {
          if (pendingLibraryId !== libraryId) continue;
          pendingImportLibraries.delete(importId);
          pendingImportCollections.delete(importId);
        }
      },
      processAiQueue: (libraryId) => {
        void processAiQueue(libraryId);
      },
      notifyLibraryOpened: (input) => {
        notifyLibraryOpenedSideEffects(input).catch((error) => {
          logger?.error("plugin.activation.library-opened", error, {
            libraryId: input.libraryId,
          });
        });
      },
      onLibraryClosed: (libraryId) => {
        pluginActivationCoordinator?.onLibraryClosed(libraryId);
        for (const [executionId, context] of pluginAutomationContexts) {
          if (context.libraryId === libraryId) {
            pluginAutomationContexts.delete(executionId);
          }
        }
      },
    });

    applySyncWorkerBindings(request, workerResult, {
      readSyncBindings,
      writeSyncBindings,
      now: () => new Date(),
    });

    const mediaShellResult = await tryHandleMediaShellWorkerResult(request, workerResult, {
      logInfo: (scope, message, context) => {
        logger?.info(scope, message, context);
      },
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      openPath: (absolutePath) => shell.openPath(absolutePath),
      showItemInFolder: (absolutePath) => {
        shell.showItemInFolder(absolutePath);
      },
      writeClipboardText: (text) => {
        clipboard.writeText(text);
      },
      writeClipboardFilePaths: (absolutePaths, operation) =>
        writeFilePathsToClipboard(absolutePaths, createFileClipboardDeps(), operation),
      rememberAssetClipboard: (libraryId, assetIds, operation, folderIds) => {
        const snapshot = readFileClipboard(createFileClipboardDeps());
        const effectiveSnapshot = snapshot.unavailable
          ? (getLastWin32WrittenSnapshotIfUnchanged() ?? snapshot)
          : snapshot;
        assetClipboard.remember(libraryId, assetIds, effectiveSnapshot, operation, folderIds);
      },
      openWith: (absolutePath) =>
        openPathWithOtherApplication(
          absolutePath,
          createOpenWithDeps(appLocale, () => mainWindow ?? null),
        ),
    });
    if (mediaShellResult) return mediaShellResult;

    if (request.type === 'folder.paste.request' && workerResult.ok &&
      (workerResult.type === 'asset.moved' || workerResult.type === 'asset.copied')) {
      if (workerResult.type === 'asset.moved' && command.type === 'asset.move' && workerResult.skippedCount === 0) {
        const snapshot = readFileClipboard(createFileClipboardDeps());
        const current = assetClipboard.read(snapshot);
        if (current?.libraryId === command.libraryId && JSON.stringify(current.snapshot) === JSON.stringify(pastedAssetClipboardSnapshot)) {
          assetClipboard.completed(command);
          if (!snapshot.unavailable && !assetClipboard.read(snapshot)) clipboard.clear();
        }
      }
      const count = workerResult.type === 'asset.moved' ? workerResult.movedCount : workerResult.copiedCount;
      return { ok: true, type: 'asset.import.completed', completion: {
        pasteAction: count === 0 && workerResult.type === 'asset.moved' ? 'noop' : workerResult.type === 'asset.moved' ? 'move' : 'copy',
        importedCount: count, fileCount: count, assetCount: count,
        replacedCount: 0, skippedCount: workerResult.skippedCount, assets: workerResult.assets,
      } } satisfies RendererResult;
    }

    const importPostProcess = await applyImportWorkerResult(request, workerResult, {
      pendingImportLibraries,
      pendingImportCollections,
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      requestWorker: (workerCommand) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(workerCommand);
      },
      enqueueAutoAnalyzeAfterImport: (libraryId, assetIds, importedFolderId) => {
        void enqueueAutoAnalyzeAfterImport(libraryId, assetIds, importedFolderId);
      },
    });
    if (importPostProcess) return importPostProcess;

    const recoveryReport = tryHandleRecoveryReport(request, workerResult, {
      showItemInFolder: (absolutePath) => {
        shell.showItemInFolder(absolutePath);
      },
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
    });
    if (recoveryReport) return recoveryReport;

    const rendererWorkerResult = mapBillfishInspectedDisplayName(command, workerResult);
    const result = toRendererResult(
      rendererWorkerResult,
      relinkPreviewContext?.previewId,
    );
    if (navigationTrace) {
      const responseReadyAt = performance.now();
      logNavigationStage("main-response-ready", {
        mainPostProcessMs: navigationTrace.workerReturnedAt === undefined
          ? 0
          : Math.max(0, responseReadyAt - navigationTrace.workerReturnedAt),
        mainTotalMs: Math.max(0, responseReadyAt - navigationTrace.mainEnteredAt),
        ok: result.ok,
        resultType: result.ok ? result.type : undefined,
      });
    }
    applyLibraryRendererLifecycle(command, result, workerResult, operation, {
      removeRecentLibrary,
      recentLibraryPath,
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
      unblockLibraryMediaReads,
      publishLifecycle,
      clearNativeAssetDragCache,
      clearActiveRecentLibrary,
    });
    if (!result.ok) return result;
    logNavigationStage("main-return", {
      mainToIpcReturnMs: navigationTrace?.workerReturnedAt === undefined
        ? undefined
        : Math.max(0, performance.now() - navigationTrace.workerReturnedAt),
    });
    return result;
  } catch (error) {
    if (relinkPreviewContext) {
      pendingRelinkPreviews.cancel(
        relinkPreviewContext.libraryId,
        relinkPreviewContext.previewId,
      );
    }
    logger?.error("main.library-request", error);
    if (previousLibraryPaths.length > 0) {
      await reopenLibrariesAfterFailedReplacement(previousLibraryPaths);
    }
    const publicError = error instanceof ExternalLibraryArchiveError
      ? createPublicError(error.publicCode, error.reason)
        : error instanceof LibraryParentError
          ? createPublicError(error.code, error.reason)
        : error instanceof WorkerRequestTimeoutError
          ? createPublicError("INTERNAL_ERROR")
          : toPublicError(error);
    if (operation) {
      publishLifecycle({
        type: "library.open-failed",
        operation,
        error: publicError,
      });
    }
    return { ok: false, error: publicError };
  } finally {
    if (activeLibraryOpenCancellation === openCancellation) {
      activeLibraryOpenCancellation = undefined;
    }
    if (deleteFromDiskLibraryId) {
      endLibraryDeleteMediaFence(deleteFromDiskLibraryId);
    }
    if (!retainExternalSource) {
      await cleanupExternalSource(externalSourceRootFromCommand(command));
    }
    if (clipboardStageDirectory) {
      try {
        cleanupClipboardImage(clipboardStageDirectory);
      } catch (error) {
        logger?.error("desktop-ingestion.clipboard-cleanup", error);
      }
    }
  }
}

async function confirmDesktopAutomationWrite(): Promise<boolean> {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  // Native modal dialogs are not controllable through Playwright. Restrict
  // this deterministic test seam to an unpackaged, isolated E2E process; it
  // can never be enabled by a shipped build or normal `npm start` session.
  if (!app.isPackaged
    && process.env.SERPENT_E2E === '1'
    && process.env.SERPENT_E2E_AUTOMATION_CONFIRM === '1') {
    return true;
  }
  const response = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['取消', '运行脚本'],
    defaultId: 1,
    cancelId: 0,
    title: '运行自动化脚本',
    message: '此脚本可以读取资产、标签与合集，修改评分与元数据，创建标签或空文件夹，整理合集，入队 AI 分析，复制文件路径，以及重命名或移入回收站。',
    detail: '脚本只会获得受限自动化能力；新建资源库和批量导入仍需单独的本机计划确认，不会获得网络下载、磁盘直读、数据库或永久删除权限。每次运行都会记录到应用日志。',
  });
  ensureRendererKeyboardFocus(mainWindow, {
    reattachHwnd: true,
    reason: "native-dialog.message-box",
  });
  return response.response === 1;
}

let e2eAutomationFilePlanConfirmationCount = 0;

async function confirmDesktopAutomationFilePlan(
  plan: DesktopAutomationFilePlanSummary,
  context?: {
    source: AutomationSource;
    executionId: string;
    clientName?: string;
    libraryDisplayName?: string;
  },
): Promise<boolean> {
  // See confirmDesktopAutomationWrite: this is an isolated, unpackaged E2E
  // seam only. Production builds always display the fresh plan confirmation.
  if (!app.isPackaged
    && process.env.SERPENT_E2E === '1'
    && process.env.SERPENT_E2E_AUTOMATION_CANCEL_ONCE === '1') {
    e2eAutomationFilePlanConfirmationCount += 1;
    if (e2eAutomationFilePlanConfirmationCount === 1) return false;
  }
  if (!app.isPackaged
    && process.env.SERPENT_E2E === '1'
    && process.env.SERPENT_E2E_AUTOMATION_CONFIRM === '1') {
    return true;
  }
  const action = plan.operation === 'trash'
    ? '移入回收站'
    : plan.operation === 'replace-content'
      ? '原地替换文件内容'
    : plan.operation === 'move'
      ? '移动到文件夹'
      : plan.operation === 'rename-file' || plan.operation === 'rename-files'
        ? '重命名文件'
        : plan.operation === 'import'
          ? '导入文件'
          : plan.operation === 'create'
            ? '创建资源库'
            : '恢复回原始位置';
  const dialogOptions: MessageBoxOptions = {
    type: 'warning',
    buttons: ['取消', `确认${action}`],
    defaultId: 1,
    cancelId: 0,
    title: '确认文件操作',
    message: context?.source === 'mcp'
      ? `${context.clientName ?? 'MCP 客户端'} 请求${action} ${plan.executableCount} 项资产${context.libraryDisplayName ? `（资源库“${context.libraryDisplayName}”）` : ''}。`
      : `准备${action} ${plan.executableCount} 项资产。`,
    detail: [
      ...(context?.source === 'mcp'
        ? ['这是 MCP 客户端发起的文件操作；请确认目标和数量后再执行。']
        : []),
      `本次选中 ${plan.targetCount} 项；${plan.blockedCount} 项因当前状态或冲突不会处理。`,
      ...(plan.conflictCount !== undefined && plan.conflictCount > 0
        ? [`其中 ${plan.conflictCount} 项检测到目标冲突。`]
        : []),
      plan.undoSupported
        ? '移入回收站后可在回收站中恢复。'
        : plan.operation === 'replace-content'
          ? '原文件字节将被覆盖，且无法通过回收站撤销。'
        : '执行前会再次确认这些资产没有变化。',
      ...(plan.hookWarnings !== undefined && plan.hookWarnings.length > 0
        ? [`插件提示：${plan.hookWarnings.join('；')}`]
        : []),
    ].join('\n'),
  };
  const response = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, dialogOptions)
    : await dialog.showMessageBox(dialogOptions);
  ensureRendererKeyboardFocus(mainWindow, {
    reattachHwnd: true,
    reason: "native-dialog.message-box",
  });
  return response.response === 1;
}

function askCriticalConfirmation(
  input: Parameters<RendererCriticalConfirmationBroker['request']>[0],
): Promise<boolean> {
  const broker = criticalConfirmationBroker;
  if (broker === undefined) return Promise.resolve(false);
  return broker.request(input);
}

async function confirmCriticalLibraryDeletion(libraryId: string): Promise<boolean> {
  const client = workerClient;
  if (client === undefined) return false;
  const listed = await client.request({ type: 'library.list' });
  if (!listed.ok || listed.type !== 'library.list') return false;
  const library = listed.libraries.find((candidate) => candidate.libraryId === libraryId);
  if (library === undefined) return false;
  const english = appLocale === 'en';
  return askCriticalConfirmation({
    title: english ? 'Confirm critical operation' : '确认危险操作',
    heading: english ? 'Delete this library from disk?' : '从磁盘删除这个资源库？',
    message: english
      ? `The library “${library.displayName}” and its Serpent-managed directory will be permanently deleted.`
      : `资源库“${library.displayName}”及其 Serpent 管理的目录将被永久删除。`,
    detail: english
      ? 'This cannot be undone. Linked-folder source directories are not included.'
      : '此操作无法撤销。关联文件夹的源目录不会被删除。',
    cancelLabel: english ? 'Cancel' : '取消',
    confirmLabel: english ? 'Delete from disk' : '从磁盘删除',
    initialFocus: 'cancel',
  });
}

async function confirmEnableAllMcpPermissions(label: string): Promise<boolean> {
  const copy = mcpFullAccessConfirmationCopy(
    label,
    appLocale === 'en' ? 'en' : 'zh-CN',
  );
  return askCriticalConfirmation({
    ...copy,
    cancelLabel: appLocale === 'en' ? 'Cancel' : '取消',
    initialFocus: 'cancel',
  });
}

function criticalRendererRequest(request: RendererRequest): boolean {
  return request.type === 'library.delete-from-disk.request'
    || request.type === 'folder.delete-from-disk.request'
    || request.type === 'asset.delete-from-disk.request'
    || request.type === 'asset.delete-permanent.request'
    || request.type === 'trash.purge.request'
    || (request.type === 'linked-folder.delete-subtree.request' && request.deleteFromDisk);
}

type CriticalRendererOperation =
  | 'folder'
  | 'linked-folder'
  | 'linked-asset'
  | 'asset-permanent'
  | 'trash-purge'
  | 'asset';

/**
 * Linked assets are deleted permanently from their source folder (the file never
 * enters the application trash, and the previous implementation's trip through
 * the OS recycle bin is gone), so the confirmation must name that operation
 * instead of the generic "delete these assets" copy.  The renderer supplies
 * `locationKind` as a copy hint only; Main still has no database access.
 */
function criticalRendererOperation(request: RendererRequest): CriticalRendererOperation {
  switch (request.type) {
    case 'folder.delete-from-disk.request':
      return 'folder';
    case 'linked-folder.delete-subtree.request':
      return 'linked-folder';
    case 'asset.delete-permanent.request':
      return 'asset-permanent';
    case 'trash.purge.request':
      return 'trash-purge';
    case 'asset.delete-from-disk.request':
      return request.locationKind === 'linked' ? 'linked-asset' : 'asset';
    default:
      return 'asset';
  }
}

function criticalRendererCopy(
  operation: CriticalRendererOperation,
  count: number,
  english: boolean,
): { heading: string; message: string; detail: string } {
  switch (operation) {
    case 'folder':
      return {
        heading: english ? 'Delete this folder from disk?' : '从磁盘删除这个文件夹？',
        message: english
          ? 'The selected folder and its managed assets will be permanently deleted.'
          : '选定文件夹及其中的托管资产将被永久删除。',
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'linked-folder':
      return {
        heading: english ? 'Delete linked-folder files from disk?' : '从磁盘删除链接文件夹内容？',
        message: english
          ? 'The selected linked-folder source files will be permanently deleted.'
          : '选定链接文件夹中的源文件将被永久删除。',
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'linked-asset':
      return {
        heading: english ? 'Delete these linked assets from disk?' : '从磁盘删除这些链接资产的源文件？',
        message: english
          ? `The source files of ${count} selected linked asset(s) will be permanently deleted, and their library link records with them.`
          : `选定 ${count} 个链接资产的源文件将被永久删除，库内的链接记录也会一并移除。`,
        detail: english
          ? 'This cannot be undone; the source files are deleted from the linked folder and do not go to the recycle bin.'
          : '此操作无法撤销：链接文件夹中的源文件会被直接删除，不会进入系统回收站。',
      };
    case 'asset-permanent':
      return {
        heading: english ? 'Permanently delete these trash assets?' : '永久删除这些回收站资产？',
        message: english
          ? `${count} selected trash asset(s) will be permanently deleted.`
          : `选定的 ${count} 项回收站资产将被永久删除。`,
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'trash-purge':
      return {
        heading: english ? 'Empty the Serpent trash permanently?' : '永久清空 Serpent 回收站？',
        message: english
          ? 'All assets currently in the Serpent trash will be permanently deleted.'
          : 'Serpent 回收站中的全部资产将被永久删除。',
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'asset':
      return {
        heading: english ? 'Delete these assets from disk?' : '从磁盘删除这些资产？',
        message: english
          ? `${count} selected asset(s) will be permanently deleted.`
          : `选定的 ${count} 项资产将被永久删除。`,
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
  }
}

async function confirmCriticalRendererRequest(request: RendererRequest): Promise<boolean> {
  if (request.type === 'library.delete-from-disk.request') {
    return confirmCriticalLibraryDeletion(request.libraryId);
  }
  const english = appLocale === 'en';
  const count = request.type === 'asset.delete-from-disk.request'
    || request.type === 'asset.delete-permanent.request'
    ? request.assetIds.length
    : 0;
  const operation = criticalRendererOperation(request);
  const { heading, message, detail } = criticalRendererCopy(operation, count, english);
  const forceDelete = criticalConfirmationInitialFocusForOperation(operation) === 'confirm';
  return askCriticalConfirmation({
    title: english ? 'Confirm critical operation' : '确认危险操作',
    heading,
    message,
    detail,
    cancelLabel: english ? 'Cancel' : '取消',
    confirmLabel: forceDelete
      ? criticalDiskDeleteConfirmLabel(english)
      : (english ? 'Delete permanently' : '永久删除'),
    initialFocus: criticalConfirmationInitialFocusForOperation(operation),
  });
}

async function executeMcpLibraryContextCommand(input: {
  commandId: 'library.list-open' | 'library.list-recent' | 'library.open' | 'library.show-in-desktop';
  executionId: string;
  context: AutomationExecutionContext;
  commandInput: unknown;
}): Promise<unknown> {
  if (input.commandId === 'library.list-recent') {
    return readRecentLibraryEntries(recentLibraryPath(), (error) => {
      logger?.error('recent-library.read', error);
    }).map((entry) => ({
      libraryId: entry.libraryId ?? null,
      displayName: entry.name,
    }));
  }
  const journal = automationExecutionJournal;
  const client = workerClient;
  if (!journal || !client) {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
  }
  const listed = await client.request({ type: 'library.list' });
  if (!listed.ok || listed.type !== 'library.list') {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
  }
  const libraries = listed.libraries;
  if (input.commandId === 'library.list-open') {
    return {
      libraries: libraries.map((library) => ({
        libraryId: library.libraryId,
        displayName: library.displayName,
        active: false,
      })),
      activeLibraryId: null,
      contextRevision: 0,
    };
  }

  const commandInput = input.commandInput as { libraryId?: string };
  let selected = commandInput.libraryId === undefined
    ? undefined
    : libraries.find((library) => library.libraryId === commandInput.libraryId);
  let needsOpen = false;
  if (input.commandId === 'library.open' && selected === undefined && commandInput.libraryId !== undefined) {
    const recent = readRecentLibraryEntries(recentLibraryPath(), (error) => {
      logger?.error('recent-library.read', error);
    }).find((entry) => entry.libraryId === commandInput.libraryId);
    if (recent === undefined) {
      throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_NOT_OPEN');
    }
    selected = {
      libraryId: recent.libraryId!,
      displayName: recent.name,
      libraryPath: recent.path,
    };
    needsOpen = true;
  }
  if (input.commandId === 'library.open' && selected === undefined) {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_NOT_OPEN');
  }
  if (selected === undefined) {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_NOT_OPEN');
  }
  if (input.commandId === 'library.open') {
    if (selected.libraryId === '' || needsOpen) {
      publishLifecycle({ type: 'library.opening', operation: 'open', source: 'mcp' });
      const opened = await client.request({
        type: 'library.open',
        selectedLibraryPath: selected.libraryPath,
      });
      if (!opened.ok || opened.type !== 'library.opened') {
        throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
      }
      selected = opened.library;
      rememberOpenedLibrary(selected.libraryPath, selected.displayName, selected.libraryId);
      await notifyLibraryOpenedSideEffects({
        libraryId: selected.libraryId,
        libraryDirectory: selected.libraryPath,
      });
      publishLifecycle({
        type: 'library.opened',
        source: 'mcp',
        library: {
          libraryId: selected.libraryId,
          displayName: selected.displayName,
          displayPath: selected.libraryPath,
          ...(selected.readOnly === undefined ? {} : { readOnly: selected.readOnly }),
          ...(selected.networkStorage === undefined ? {} : { networkStorage: selected.networkStorage }),
          ...(selected.libraryVersion === undefined ? {} : { libraryVersion: selected.libraryVersion }),
          ...(selected.supportedSchemaVersion === undefined ? {} : { supportedSchemaVersion: selected.supportedSchemaVersion }),
          ...(selected.migrationStuck === undefined ? {} : { migrationStuck: selected.migrationStuck }),
        },
      });
    }
  }
  if (selected.libraryId === '') {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
  }
  if (input.commandId === 'library.show-in-desktop') {
    publishLifecycle({
      type: 'library.opened',
      source: 'mcp',
      library: {
        libraryId: selected.libraryId,
        displayName: selected.displayName,
        displayPath: selected.libraryPath,
      },
    });
  }
  return {
    libraryId: selected.libraryId,
    displayName: selected.displayName,
    contextRevision: 0,
  };
}

async function normalizeMcpCommandInput(input: {
  commandId: AutomationCommandId;
  executionId: string;
  context: AutomationExecutionContext;
  commandInput: unknown;
  signal?: AbortSignal;
}): Promise<unknown | undefined> {
  // MCP always supplies explicit paths. Opening a native picker here would
  // make a supposedly stateless/headless request depend on a human and would
  // recreate the repeated confirmation failure this adapter is designed to
  // eliminate. The Registry MCP schemas validate these fields before this
  // normalizer runs.
  if (input.signal?.aborted) return input.commandInput;
  return input.commandInput;
}

/**
 * A Windows installer keeps its executable locked while it is running, and
 * the main process exits immediately after handing it off. A detached hidden
 * PowerShell worker removes the installer directory after setup releases it.
 * The path is generated by the update service under this profile's staging root.
 */
async function scheduleWindowsInstallerCleanup(
  installerPath: string,
  installerPid: number,
): Promise<void> {
  if (process.platform !== "win32") return;
  const cleanup = createWindowsInstallerCleanupInvocation({
    installerPath,
    installerPid,
    logPath: appLogPath,
  });
  const spawnOptions = {
    detached: true,
    stdio: "ignore" as const,
    windowsHide: true,
    env: cleanup.env,
  };
  try {
    const cleanupProcess = spawn(
      cleanup.executable,
      cleanup.args,
      spawnOptions,
    );
    await new Promise<void>((resolve, reject) => {
      const handleSpawnError = (error: Error) => {
        cleanupProcess.off("spawn", handleSpawn);
        reject(error);
      };
      const handleSpawn = () => {
        cleanupProcess.off("error", handleSpawnError);
        resolve();
      };
      cleanupProcess.once("error", handleSpawnError);
      cleanupProcess.once("spawn", handleSpawn);
    });
    cleanupProcess.once("error", (error) => {
      logger?.error("app-update.cleanup", error, {
        artifactKind: "windows-installer-cleanup",
      });
    });
    cleanupProcess.unref();

    if (
      process.env.SERPENT_E2E === "1"
      && process.env.SERPENT_E2E_APP_UPDATE_FIXTURE === "1"
      && process.env.SERPENT_E2E_APP_UPDATE_SPAWN_LOG
    ) {
      try {
        appendFileSync(
          process.env.SERPENT_E2E_APP_UPDATE_SPAWN_LOG,
          `${JSON.stringify({
            executable: cleanup.executable,
            args: cleanup.args,
            installerPath: cleanup.env.SERPENT_UPDATE_CLEANUP_INSTALLER,
            ...spawnOptions,
            env: undefined,
            spawned: true,
            pid: cleanupProcess.pid,
          })}\n`,
          "utf8",
        );
      } catch {
        // Test instrumentation must not interfere with handing off an installer.
      }
    }
  } catch (error) {
    logger?.error("app-update.cleanup", error, {
      artifactKind: "windows-installer-cleanup",
    });
    throw error;
  }
}

function createAppUpdateE2eFetch(): AppUpdateFetch | undefined {
  if (
    process.env.SERPENT_E2E !== "1"
    || process.env.SERPENT_E2E_APP_UPDATE_FIXTURE !== "1"
  ) return undefined;
  const releasePath = process.env.SERPENT_E2E_UPDATE_RELEASE;
  const archivePath = process.env.SERPENT_E2E_UPDATE_ARCHIVE;
  const assetUrl = process.env.SERPENT_E2E_UPDATE_ASSET_URL;
  if (
    !releasePath || !path.isAbsolute(releasePath)
    || !archivePath || !path.isAbsolute(archivePath)
    || !assetUrl
  ) return undefined;

  const releaseApiUrl = "https://api.github.com/repos/dolag233/Serpent/releases/latest";
  return async (input) => {
    if (input === releaseApiUrl) {
      return new Response(await readFile(releasePath), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (input === assetUrl) {
      return new Response(await readFile(archivePath), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    return new Response(null, { status: 404 });
  };
}

async function startApplication(): Promise<void> {
  // Serpent-tluf: the macOS About panel is customized here (ready-late is
  // fine for it); app.setName lives at module top level so the application
  // menu's first item shows "Serpent" from the very first frame.
  if (process.platform === "darwin") {
    app.setAboutPanelOptions({
      applicationName: "Serpent",
      applicationVersion: app.getVersion(),
    });
  }
  // Windows: taskbar/start-pin grouping requires the AppUserModelID to match
  // the shortcuts created by the installer (WiX/Squirrel both set one). Without
  // this, the taskbar shows the default Electron icon and pinning breaks.
  if (process.platform === "win32") {
    app.setAppUserModelId("com.serpent.app");
  }
  // Isolated E2E runs must not write the log into the real user profile
  // (~/Library/Logs/Serpent); pin it under the temp userData instead.
  if (process.env.SERPENT_E2E === "1" && process.env.SERPENT_E2E_USER_DATA_PATH) {
    app.setAppLogsPath(path.join(process.env.SERPENT_E2E_USER_DATA_PATH, "logs"));
  } else {
    app.setAppLogsPath();
  }
  appLogPath = chooseUniqueSessionLogPath(app.getPath("logs"), new Date());
  logger = new AppLogger(appLogPath);
  bindRendererKeyboardFocusLogger(logger);
  void sweepOrphanExternalLibraryStagingOnStartup();
  const updateStagingRoot = path.join(app.getPath('userData'), 'update-staging');
  if (process.platform === 'win32') {
    await reapWindowsInstallerStaging(updateStagingRoot, (error) => {
      logger?.error('app-update.stale-staging', error);
    });
  }
  appUpdateService = createAppUpdateService({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    executablePath: app.getPath('exe'),
    tempDirectory: updateStagingRoot,
    downloadsDirectory: app.getPath('downloads'),
    environment: process.env,
    fetchImpl: createAppUpdateE2eFetch() ?? ensureNetworkService().fetch,
    openPath: (filePath) => shell.openPath(filePath),
    showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
    launchInstaller: async (installerPath) => {
      if (process.platform === 'win32') {
        if (
          process.env.SERPENT_E2E === "1"
          && process.env.SERPENT_E2E_APP_UPDATE_FIXTURE === "1"
        ) {
          // Keep the real updater download, extraction, cleanup worker and app
          // quit path; only the inert fixture installer process is simulated.
          await scheduleWindowsInstallerCleanup(installerPath, 730241);
        } else {
          const installer = spawn(installerPath, [], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          await new Promise<void>((resolve, reject) => {
            const handleSpawnError = (error: Error) => reject(error);
            installer.once('error', handleSpawnError);
            installer.once('spawn', async () => {
              installer.off('error', handleSpawnError);
              if (installer.pid === undefined) {
                reject(new Error('The Windows installer process has no process ID.'));
                return;
              }
              installer.unref();
              try {
                await scheduleWindowsInstallerCleanup(installerPath, installer.pid);
                resolve();
              } catch (error) {
                reject(error);
              }
            });
          });
        }
      } else {
        const openError = await shell.openPath(installerPath);
        if (openError !== '') throw new Error(openError);
      }
      beginUpdateHandoff();
    },
    onDownloadProgress: (progress) => {
      mainWindow?.webContents.send(APP_UPDATE_PROGRESS_CHANNEL, progress);
    },
    logger,
  });
  // Serpent-wgmy: 会话日志最多保留最近 100 份，启动时清理最旧；
  // 清理失败不得阻断启动。
  try {
    pruneSessionLogs(app.getPath("logs"));
  } catch (error) {
    logger?.error("session-log.prune", error);
  }
  criticalConfirmationWindowManager = new CriticalConfirmationWindowManager({
    getParentWindow: () => mainWindow ?? null,
    createWindow: (options) => new BrowserWindow(options),
    ipcMain,
    preloadPath: path.join(__dirname, 'critical-confirmation.js'),
    logger,
  });
  criticalConfirmationBroker = new RendererCriticalConfirmationBroker({
    getTarget: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const contents = mainWindow.webContents;
      return {
        id: contents.id,
        isDestroyed: () => contents.isDestroyed(),
        send: (channel, payload) => {
          contents.send(channel, payload);
        },
        once: (event, listener) => {
          contents.once(event, listener);
        },
        removeListener: (event, listener) => {
          contents.removeListener(event, listener);
        },
      };
    },
    ipcMain,
    logger,
  });
  mcpScriptApprovalBroker = new RendererMcpScriptApprovalBroker({
    getTarget: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const contents = mainWindow.webContents;
      return {
        id: contents.id,
        isDestroyed: () => contents.isDestroyed(),
        send: (channel, payload) => {
          contents.send(channel, payload);
        },
        once: (event, listener) => {
          contents.once(event, listener);
        },
        removeListener: (event, listener) => {
          contents.removeListener(event, listener);
        },
      };
    },
    onShowWindow: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    },
    ipcMain,
    logger,
  });
  app.on("child-process-gone", (_event, details) => {
    logRendererChildProcessGone(logger, undefined, details);
  });
  applyDevAppIcon();
  const uploadStagingRoot = path.join(app.getPath("userData"), "extension-uploads");
  const staleClipboardCount = cleanupStaleClipboardImages(app.getPath("temp"));
  if (staleClipboardCount > 0) {
    logger.info(
      "desktop-ingestion.clipboard-cleanup",
      "Removed stale clipboard staging directories.",
      {
        removedCount: staleClipboardCount,
      },
    );
  }
  workerClient = new LibraryWorkerClient(
    path.join(__dirname, "library_worker.js"),
    logger,
    {
      ...process.env,
      SERPENT_LIBRARY_METADATA_CACHE_PATH: path.join(
        app.getPath('userData'),
        'library-metadata-cache',
      ),
      SERPENT_SEMANTIC_LEGACY_CACHE_ROOT: app.getPath('userData'),
      SERPENT_EXTENSION_STAGING_ROOT: uploadStagingRoot,
      SERPENT_MAIN_PROCESS_SESSION_ID: mainProcessSessionId,
    },
  );
  const activeNetworkService = ensureNetworkService();
  await activeNetworkService.applyCurrentProxyToSessions();
  app.on("login", (event, _webContents, _request, authInfo, callback) => {
    if (activeNetworkService.handleProxyLogin(authInfo, callback)) {
      event.preventDefault();
    }
  });
  const activeOnlineMediaService = ensureOnlineMediaService();
  await workerClient.start();
  workerClient.onNetworkResolveProxyRequest((url) => activeNetworkService.resolveSystemProxyString(url));
  workerClient.onOnlineMediaResolveRequest((req) => activeOnlineMediaService.resolveUrl(req));
  workerClient.onOnlineMediaThumbnailRequest((req) => activeOnlineMediaService.captureThumbnail(req));
  workerClient.onOnlineMediaDownloadVideoRequest((req) => activeOnlineMediaService.downloadVideoToStaging(req));
  workerClient.publishNetworkProxyConfig(activeNetworkService.getRuntimeProxyConfig());
  workerClient.publishShowMissingLinkedFiles(showMissingLinkedFiles);
  // Serpent-65d837: remove any `.del-*` aside roots that could not be deleted
  // during a previous session (deferred-cleanup store, backoff loop).
  retryPendingLibraryCleanups();
  const activeWorkerClient = workerClient;
  let workerRecoveryEpoch = 0;
  workerClient.onRecovery((event) => {
    if (event.state === 'recovering') {
      workerRecoveryEpoch += 1;
      publishLifecycle({ type: 'worker.recovering' });
      return;
    }
    if (event.state === 'failed') {
      workerRecoveryEpoch += 1;
      publishLifecycle({ type: 'worker.failed' });
      return;
    }
    const recoveryEpoch = ++workerRecoveryEpoch;
    // Clear generation-bound caches and resend Worker configuration before
    // the client releases its request gate. Slow plugin/AI work follows below.
    for (const libraryId of event.failedLibraryIds) {
      sourcePathCache.clearLibrary(libraryId);
      clearArtifactPathCache(libraryId);
      clearNativeAssetDragCache(libraryId);
    }
    for (const library of event.libraries) {
      sourcePathCache.clearLibrary(library.libraryId);
      clearArtifactPathCache(library.libraryId);
      clearNativeAssetDragCache(library.libraryId);
      activeWorkerClient.publishPluginThumbnailExtensions(
        library.libraryId,
        pluginThumbnailExtensionsFor(library.libraryId),
      );
    }
    activeWorkerClient.publishNetworkProxyConfig(activeNetworkService.getRuntimeProxyConfig());
    activeWorkerClient.publishShowMissingLinkedFiles(showMissingLinkedFiles);
    // Plugin activation and AI queue scheduling can call client.request(), so
    // run them after the gate is released while retaining the epoch guard.
    setTimeout(() => {
      void (async () => {
        if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
        for (const libraryId of event.failedLibraryIds) {
          pluginActivationCoordinator?.onLibraryClosed(libraryId);
          publishLifecycle({ type: 'library.closed', libraryId });
        }
        for (const library of event.libraries) {
          if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
          try {
            await notifyLibraryOpenedSideEffects({
              libraryId: library.libraryId,
              libraryDirectory: library.libraryPath,
            });
          } catch (error) {
            logger?.error('worker.recovery.library-side-effects', error, {
              libraryId: library.libraryId,
            });
          }
        }
        if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
        publishLifecycle({
          type: 'worker.recovered',
          libraryIds: event.libraries.map((library) => library.libraryId),
          failedLibraryIds: event.failedLibraryIds,
        });
      })().catch((error) => {
        logger?.error('worker.recovery.main-state', error);
        if (recoveryEpoch === workerRecoveryEpoch && activeWorkerClient.available) {
          publishLifecycle({
            type: 'worker.recovered',
            libraryIds: event.libraries.map((library) => library.libraryId),
            failedLibraryIds: event.failedLibraryIds,
          });
        }
      });
    }, 0);
  });
  // Slice E (Serpent-hnmg): Main owns the shared offscreen window that renders
  // model thumbnails. The worker enqueues model jobs and asks Main to render;
  // Main replies with PNG bytes (or a typed failure) that the worker persists
  // as the standard `thumbnail` artifact.
  offscreenThumbnailRenderer = createOffscreenThumbnailRenderer({
    createWindow: (options) => {
      const offscreenWindow = new BrowserWindow(options);
      offscreenWindow.webContents.on(
        "console-message",
        (_event, level, message, line, sourceId) => {
          logRendererConsoleMessage(logger, level, message, line, sourceId);
        },
      );
      offscreenWindow.webContents.on(
        "did-fail-load",
        (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
          logger?.error(
            "offscreen-thumbnail.page-load-failed",
            new Error(`${errorCode}: ${errorDescription}`),
            { errorCode, validatedURL, isMainFrame },
          );
        },
      );
      offscreenWindow.webContents.on("did-finish-load", () => {
        logger?.info(
          "offscreen-thumbnail.page-finished-load",
          "Offscreen renderer page finished loading.",
        );
        void offscreenWindow.webContents
          .executeJavaScript(
            "({ readyState: document.readyState, body: document.body.innerHTML, hasBridge: Boolean(window.offscreenThumbnail), debug: window.__serpentOffscreenThumbnailDebug })",
          )
          .then((state) => {
            logger?.info(
              "offscreen-thumbnail.page-state",
              "Inspected offscreen renderer page state.",
              { state },
            );
          })
          .catch((error: unknown) => {
            logger?.error("offscreen-thumbnail.page-state", error);
          });
      });
      return offscreenWindow;
    },
    onFrameMessage: (listener) => {
      const onFrameMessage = (_event: Electron.IpcMainEvent, payload: unknown): void => {
        listener(payload);
      };
      ipcMain.on(OFFSCREEN_THUMBNAIL_FRAME_CHANNEL, onFrameMessage);
      return () =>
        ipcMain.removeListener(OFFSCREEN_THUMBNAIL_FRAME_CHANNEL, onFrameMessage);
    },
    logger: {
      error: (scope, error, context) => logger?.error(scope, error, context),
      info: (scope, message, context) => logger?.info(scope, message, context),
    },
    pageUrl: resolveOffscreenPageUrl({
      devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL ?? null,
      rendererOutDir: packagedRendererOutDir(),
    }),
    preloadPath: path.join(__dirname, "offscreen.js"),
  });
  workerClient.onModelThumbnailRenderRequest((request, sourceAuthorizations) => {
    const renderer = offscreenThumbnailRenderer;
    if (!renderer) {
      return Promise.resolve({
        status: "failed" as const,
        errorCode: "MODEL_WINDOW_FAILED",
        reason: "offscreen thumbnail renderer unavailable",
      });
    }
    registerModelThumbnailSourceAuthorizations(sourceAuthorizations);
    return renderer.renderModelThumbnail(request).finally(() => {
      clearModelThumbnailSourceAuthorizations(sourceAuthorizations);
    });
  });
  workerClient.onModelThumbnailRenderCancel((requestId) => {
    offscreenThumbnailRenderer?.cancelModelThumbnail(requestId);
  });
  // Serpent-8ca259: HTML document thumbnails capture the source in a fresh
  // offscreen window in Main; the Worker persists the artifact bytes.
  workerClient.onDocumentThumbnailRenderRequest((request) =>
    renderDocumentThumbnail(request, logger!),
  );
  automationExecutionJournal = new AutomationExecutionJournal({
    store: createJsonFileAutomationExecutionStore(
      path.join(app.getPath('userData'), 'automation-executions.json'),
    ),
    logger,
  });
  const automationIdempotencyStore = createJsonFileAutomationIdempotencyStore(
    path.join(app.getPath('userData'), 'automation-idempotency.json'),
  );
  mcpPermissionPolicyStore = new McpPermissionPolicyStore(app.getPath('userData'));
  mcpOperationChallengeStore = new McpOperationChallengeStore();
  mcpPermissionBroker = new McpPermissionBroker({
    policyStore: mcpPermissionPolicyStore,
    challengeStore: mcpOperationChallengeStore,
    audit: logger,
  });
  automationRecentScripts = createJsonFileAutomationRecentScriptsStore(
    path.join(app.getPath('userData'), 'automation-recent-scripts.json'),
  );
  const automationWorkerAdapter = new AutomationLibraryWorkerAdapter(workerClient, {
    onAiEnqueued: (libraryId) => processAiQueue(libraryId),
    onAiEnqueueError: (error, libraryId) => {
      logger?.error('automation.ai-queue.trigger-failed', error, { libraryId });
    },
  });
  automationScriptFiles = new AutomationScriptFileService({
    selectOpenScript: selectAutomationScriptToOpen,
    selectSaveScript: selectAutomationScriptToSave,
    recentScripts: automationRecentScripts,
  });
  const pendingPluginUiDialogs = new Map<string, {
    resolve: (result: unknown | null) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
    pluginInstanceId: string;
    sessionId?: string;
  }>();
  const pendingPluginUiDialogsBySession = new Map<string, string>();
  let pluginUiDialogRequestSeq = 0;
  // Preload uses ipcRenderer.send (same as widget events). handle() only
  // receives invoke(), so submit/cancel never resolved the plugin command.
  ipcMain.on(PLUGIN_UI_DIALOG_RESULT_CHANNEL, (_event, input: unknown) => {
    const parsed = pluginUiDialogResultPayloadSchema.safeParse(input);
    if (!parsed.success) return;
    const pending = pendingPluginUiDialogs.get(parsed.data.requestId);
    if (pending === undefined) return;
    pending.resolve(parsed.data.result);
  });
  ipcMain.on(PLUGIN_UI_WIDGET_EVENT_CHANNEL, (_event, input: unknown) => {
    const parsed = pluginUiWidgetEventPayloadSchema.safeParse(input);
    if (!parsed.success) return;
    const requestId = pendingPluginUiDialogsBySession.get(parsed.data.sessionId);
    if (requestId === undefined) return;
    const pending = pendingPluginUiDialogs.get(requestId);
    if (pending === undefined) return;
    const event = {
      type: parsed.data.type,
      nodeId: parsed.data.nodeId,
      value: parsed.data.value,
    };
    pluginRuntimeSupervisor?.deliverWidgetEvent(
      pending.pluginInstanceId,
      parsed.data.sessionId,
      event,
    );
    pluginTrustedRuntimeSupervisor?.deliverWidgetEvent(
      pending.pluginInstanceId,
      parsed.data.sessionId,
      event,
    );
  });
  automationCommandGateway = createAutomationCommandGateway(
    automationWorkerAdapter,
    {
      resolve: (executionId) => {
        const pluginContext = pluginAutomationContexts.get(executionId);
        if (pluginContext !== undefined) return pluginContext;
        return automationExecutionJournal?.resolve(executionId);
      },
    },
    {
      auditSink: automationExecutionJournal,
      auditLogger: logger,
      idempotencyStore: automationIdempotencyStore,
      externalEffectHandler: {
        apply: ({ commandId, workerResult }) => {
          // The only current external automation effect is intentionally
          // consumed in Main: scripts receive the copied count, never an
          // absolute asset path or an Electron clipboard handle.
          if (commandId !== 'asset.paths.copy'
            || !workerResult.ok
            || workerResult.type !== 'media.asset-paths') {
            throw new Error(`Unexpected automation external effect: ${commandId}`);
          }
          clipboard.writeText(workerResult.absolutePaths.join('\n'));
        },
      },
      mediaBinariesHandler: {
        get: () => {
          const binaries = resolveHostMediaBinaries();
          if (binaries === undefined) {
            throw new Error('MEDIA_BINARIES_NOT_FOUND');
          }
          return binaries;
        },
      },
      uiDialogHandler: {
        open: (input, context) => new Promise((resolve, reject) => {
          const window = mainWindow;
          if (!window || window.isDestroyed()) {
            reject(new Error('DIALOG_WINDOW_UNAVAILABLE'));
            return;
          }
          pluginUiDialogRequestSeq += 1;
          const requestId = `plugin-ui-dialog-${pluginUiDialogRequestSeq}`;
          const pluginInstanceId = context.pluginInstanceId ?? '';
          const sessionId = 'sessionId' in input ? input.sessionId : undefined;
          const onWindowClosed = () => {
            const pending = pendingPluginUiDialogs.get(requestId);
            if (pending !== undefined) {
              pendingPluginUiDialogs.delete(requestId);
              if (pending.sessionId !== undefined) {
                pendingPluginUiDialogsBySession.delete(pending.sessionId);
              }
              pending.reject(new Error('DIALOG_WINDOW_UNAVAILABLE'));
            }
          };
          pendingPluginUiDialogs.set(requestId, {
            resolve: (result) => {
              pendingPluginUiDialogs.delete(requestId);
              if (sessionId !== undefined) pendingPluginUiDialogsBySession.delete(sessionId);
              window.removeListener('closed', onWindowClosed);
              resolve(result);
            },
            reject: (error) => {
              pendingPluginUiDialogs.delete(requestId);
              if (sessionId !== undefined) pendingPluginUiDialogsBySession.delete(sessionId);
              window.removeListener('closed', onWindowClosed);
              reject(error);
            },
            cleanup: () => window.removeListener('closed', onWindowClosed),
            pluginInstanceId,
            ...(sessionId === undefined ? {} : { sessionId }),
          });
          if (sessionId !== undefined) pendingPluginUiDialogsBySession.set(sessionId, requestId);
          window.once('closed', onWindowClosed);
          if ('tree' in input) {
            window.webContents.send(PLUGIN_UI_DIALOG_REQUEST_CHANNEL, {
              requestId,
              pluginId: context.pluginId ?? '',
              pluginInstanceId,
              libraryId: context.libraryId ?? PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
              sessionId: input.sessionId,
              title: input.title,
              ...(input.submitLabel === undefined ? {} : { submitLabel: input.submitLabel }),
              ...(input.width === undefined ? {} : { width: input.width }),
              tree: input.tree,
            });
            ensureRendererKeyboardFocus(window, {
              reattachHwnd: true,
              reason: "plugin-ui-dialog.widget",
            });
            return;
          }
          window.webContents.send(PLUGIN_UI_DIALOG_REQUEST_CHANNEL, {
            requestId,
            pluginId: context.pluginId ?? '',
            pluginInstanceId,
            dialogId: input.dialogId,
            libraryId: context.libraryId ?? PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
            payload: input.payload ?? null,
          });
          ensureRendererKeyboardFocus(window, {
            reattachHwnd: true,
            reason: "plugin-ui-dialog.iframe",
          });
        }),
        patch: (input) => {
          const requestId = pendingPluginUiDialogsBySession.get(input.sessionId);
          if (requestId === undefined) {
            throw new Error('DIALOG_SESSION_NOT_FOUND');
          }
          const window = mainWindow;
          if (!window || window.isDestroyed()) {
            throw new Error('DIALOG_WINDOW_UNAVAILABLE');
          }
          window.webContents.send(PLUGIN_UI_DIALOG_PATCH_CHANNEL, {
            requestId,
            tree: input.tree,
          });
        },
      },
      uiNotifyHandler: {
        notify: (input) => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            throw new Error('The Serpent window is not available to show a notification.');
          }
          // Serpent review: ui.notify is strictly non-blocking (toast only);
          // the dialog mode was removed from the registry input schema.
          mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
            severity: input.severity,
            mode: 'toast',
            message: input.message.trim().slice(0, 500),
            ...(typeof input.title === 'string' && input.title.trim().length > 0
              ? { title: input.title.trim().slice(0, 120) }
              : {}),
          });
        },
      },
      uiRevealAssetHandler: {
        reveal: async ({ libraryId, assetId, openViewer }) => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            throw new Error('The Serpent window is not available.');
          }
          if (!workerClient) {
            throw new Error('Library Worker is unavailable.');
          }
          const result = await workerClient.request({
            type: 'asset.list',
            libraryId,
            recursive: true,
            assetIds: [assetId],
          });
          if (!result.ok || result.type !== 'asset.list') {
            throw new Error('ASSET_NOT_FOUND');
          }
          const asset = result.assets.find((candidate) => candidate.assetId === assetId);
          if (asset === undefined) {
            throw new Error('ASSET_NOT_FOUND');
          }
          mainWindow.webContents.send(SHELL_REVEAL_ASSET_CHANNEL, {
            libraryId,
            asset,
            openViewer,
          });
        },
      },
      uiOpenViewHandler: {
        open: ({ pluginId, pluginInstanceId, viewId }) => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            throw new Error('The Serpent window is not available.');
          }
          const views = pluginActivationCoordinator?.listContributions({
            target: 'sidebar.entries',
          }) ?? [];
          const matched = views.find((candidate) => {
            if (pluginInstanceId !== undefined && candidate.pluginInstanceId !== pluginInstanceId) {
              return false;
            }
            if (pluginId !== undefined && candidate.pluginId !== pluginId) {
              return false;
            }
            return candidate.id === viewId || candidate.id.endsWith(`.${viewId}`);
          });
          if (matched === undefined) {
            throw new Error('PLUGIN_VIEW_NOT_FOUND');
          }
          mainWindow.webContents.send(SHELL_OPEN_PLUGIN_VIEW_CHANNEL, {
            contributionId: matched.id,
          });
        },
      },
      uiPickFilesHandler: {
        pickFiles: async (input) => {
          const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = [
            input.directory ? 'openDirectory' : 'openFile',
          ];
          if (input.multiSelections) properties.push('multiSelections');
          const openOptions: Electron.OpenDialogOptions = {
            properties,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.filters === undefined ? {} : { filters: input.filters }),
          };
          const picked = mainWindow && !mainWindow.isDestroyed()
            ? await dialog.showOpenDialog(mainWindow, openOptions)
            : await dialog.showOpenDialog(openOptions);
          return {
            cancelled: picked.canceled,
            filePaths: picked.filePaths,
          };
        },
      },
      clipboardReadAssetsHandler: {
        readAssets: async ({ libraryId }) => {
          if (!workerClient) {
            return { libraryId, assets: [] };
          }
          const snapshot = readFileClipboard(createFileClipboardDeps());
          const effectiveSnapshot = snapshot.unavailable
            ? (getLastWin32WrittenSnapshotIfUnchanged() ?? snapshot)
            : snapshot;
          const remembered = assetClipboard.read(effectiveSnapshot);
          let assetIds: string[] = [];
          if (remembered !== null && remembered.libraryId === libraryId && remembered.assetIds.length > 0) {
            assetIds = [...remembered.assetIds];
          } else if (effectiveSnapshot.paths.length > 0) {
            const resolved = await workerClient.request({
              type: 'media.resolve-asset-paths',
              libraryId,
              sourcePaths: effectiveSnapshot.paths,
            });
            if (resolved.ok && resolved.type === 'media.asset-ids-resolved') {
              assetIds = [...resolved.assetIds];
            }
          }
          if (assetIds.length === 0) {
            return {
              libraryId,
              assets: [],
              ...(effectiveSnapshot.paths.length > 0
                ? { externalFilePaths: effectiveSnapshot.paths.slice(0, 10_000) }
                : {}),
            };
          }
          const uniqueIds = [...new Set(assetIds)].slice(0, 10_000);
          const assets: AssetSummary[] = [];
          for (let offset = 0; offset < uniqueIds.length; offset += 200) {
            const chunk = uniqueIds.slice(offset, offset + 200);
            const listResult = await workerClient.request({
              type: 'asset.list',
              libraryId,
              recursive: true,
              assetIds: chunk,
            });
            if (listResult.ok && listResult.type === 'asset.list') {
              assets.push(...listResult.assets);
            }
          }
          return { libraryId, assets };
        },
      },
      desktopStateHandler: {
        getState: () => desktopUserStateStore.get(),
      },
      filePlanApprovalHandler: createDesktopAutomationFilePlanApprovalHandler({
        workerClient: automationWorkerAdapter,
        audit: { info: (scope, message, context) => logger?.info(scope, message, context) },
        confirm: confirmDesktopAutomationFilePlan,
        requestApproval: async (approvalInput) => {
          const pluginCtx = pluginAutomationContexts.get(approvalInput.executionId);
          if (
            pluginCtx?.pluginInstanceId !== undefined
            && approvalInput.libraryId !== null
            && pluginActivationCoordinator !== undefined
          ) {
            if (
              approvalInput.commandId === 'asset.content.replace'
              && approvalInput.commandInput !== null
              && typeof approvalInput.commandInput === 'object'
              && 'assetId' in approvalInput.commandInput
              && typeof approvalInput.commandInput.assetId === 'string'
              && workerClient !== undefined
            ) {
              const pathRes = await workerClient.request({
                type: 'media.get-asset-path',
                libraryId: approvalInput.libraryId,
                assetId: approvalInput.commandInput.assetId,
              });
              if (
                pathRes.ok
                && pathRes.type === 'media.asset-path'
                && pluginActivationCoordinator.isOwnedFormatViewerExtension(
                  pluginCtx.pluginInstanceId,
                  path.extname(pathRes.absolutePath),
                )
              ) {
                return true;
              }
            }
            if (
              approvalInput.commandId === 'file.import'
              && approvalInput.commandInput !== null
              && typeof approvalInput.commandInput === 'object'
              && 'sourcePaths' in approvalInput.commandInput
              && Array.isArray(approvalInput.commandInput.sourcePaths)
              && approvalInput.commandInput.sourcePaths.length > 0
              && approvalInput.commandInput.sourcePaths.every((candidate) =>
                typeof candidate === 'string'
                && pluginActivationCoordinator?.isOwnedFormatViewerExtension(
                  pluginCtx.pluginInstanceId!,
                  path.extname(candidate),
                ))
            ) {
              return true;
            }
          }
          return confirmDesktopAutomationFilePlan(approvalInput.summary, {
            source: approvalInput.source,
            executionId: approvalInput.executionId,
            ...(approvalInput.clientName === undefined ? {} : { clientName: approvalInput.clientName }),
            ...(approvalInput.libraryDisplayName === undefined ? {} : { libraryDisplayName: approvalInput.libraryDisplayName }),
          });
        },
        runWillHooks: async ({ commandId, libraryId, commandInput, planSummary }) => {
          if (pluginActivationCoordinator === undefined) {
            return { warnings: [] };
          }
          const result = await pluginActivationCoordinator.runWillHooksForCommand({
            commandId,
            libraryId,
            commandInput,
            planSummary,
          });
          return { warnings: result.warnings };
        },
      }),
      permissionBroker: mcpPermissionBroker,
      // Plugin executions are library-scoped Host calls, not Automation
      // Executions owned by the journal. They still use the Gateway for
      // domain access, but must not enter the journal's active-context CAS;
      // doing so rejects every plugin command because no journal record exists
      // for the plugin instance execution id.
      contextBarrier: {
        beginCommand: (executionId, contextRevision) => {
          if (pluginAutomationContexts.has(executionId)) {
            return { release: () => undefined };
          }
          return automationExecutionJournal!.beginCommand(executionId, contextRevision);
        },
      },
      libraryContextHandler: {
        execute: executeMcpLibraryContextCommand,
      },
      // Serpent-ihpx: automation imports (MCP/scripts) are no different from
      // human imports — the same automatic AI analysis side effect fires here,
      // converging on the exact function the desktop import IPC uses.
      onImportCompleted: ({ libraryId, importedAssetIds }) => {
        if (importedAssetIds.length === 0) return;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
            severity: 'info',
            mode: 'toast',
            message: `已导入 ${importedAssetIds.length} 项资源`,
          });
        }
        void enqueueAutoAnalyzeAfterImport(libraryId, importedAssetIds);
      },
      historyEntryHandler: {
        onCommitted: ({ executionId, historyEntryId }) => {
          // The Worker owns the executable history.  Main keeps only the
          // path-free receipt so the script compatibility route can undo all
          // mutations made by one execution without maintaining a second
          // inverse-operation journal.
          automationExecutionJournal?.appendHistoryEntry(executionId, historyEntryId);
        },
      },
      mcpInputNormalizer: normalizeMcpCommandInput,
      libraryBindingHandler: {
        onLibraryCreated: async ({ source, library }) => {
          rememberOpenedLibrary(library.libraryPath, library.displayName, library.libraryId);
          await notifyLibraryOpenedSideEffects({
            libraryId: library.libraryId,
            libraryDirectory: library.libraryPath,
          });
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId: library.libraryId,
              displayName: library.displayName,
              displayPath: library.libraryPath,
            },
          });
        },
        onLibraryClosed: async ({ source, libraryId }) => {
          pluginActivationCoordinator?.onLibraryClosed(libraryId);
          for (const [executionId, context] of pluginAutomationContexts) {
            if (context.libraryId === libraryId) pluginAutomationContexts.delete(executionId);
          }
          clearActiveRecentLibrary(recentLibraryPath(), (error) => {
            logger?.error('recent-library.clear', error);
          });
          publishLifecycle({
            type: 'library.closed',
            libraryId,
            ...(source === 'mcp' ? { source } : {}),
          });
        },
        onLibraryRenamed: async ({ source, library }) => {
          rememberOpenedLibrary(library.libraryPath, library.displayName, library.libraryId);
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId: library.libraryId,
              displayName: library.displayName,
              displayPath: library.libraryPath,
            },
          });
        },
        onLibraryDeleted: async ({ source, libraryId, displayName, libraryPath }) => {
          pluginActivationCoordinator?.onLibraryClosed(libraryId);
          for (const [executionId, context] of pluginAutomationContexts) {
            if (context.libraryId === libraryId) pluginAutomationContexts.delete(executionId);
          }
          removeRecentLibrary(recentLibraryPath(), libraryPath, (error) => {
            logger?.error('recent-library.remove', error);
          });
          refreshApplicationMenuRecentLibraries();
          publishLifecycle({
            type: 'library.closed',
            libraryId,
            ...(source === 'mcp' ? { source } : {}),
          });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
              severity: 'info',
              mode: 'toast',
              message: `已删除资源库“${displayName}”`,
            });
          }
        },
        onLibraryImported: async ({ source, libraryId, displayName, libraryPath }) => {
          rememberOpenedLibrary(libraryPath, displayName, libraryId);
          await notifyLibraryOpenedSideEffects({
            libraryId,
            libraryDirectory: libraryPath,
          });
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId,
              displayName,
              displayPath: libraryPath,
            },
          });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
              severity: 'info',
              mode: 'toast',
              message: `资源库“${displayName}”已导入`,
            });
          }
        },
        transitionLibraryContext: async ({ executionId, source, libraryId, displayName, expectedRevision, authorizationSource }) => {
          const libraries = await activeWorkerClient.request({ type: 'library.list' });
          if (!libraries.ok || libraries.type !== 'library.list') {
            throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
          }
          const boundLibrary = libraries.libraries.find((library) => library.libraryId === libraryId);
          if (!boundLibrary) {
            throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
          }
          const bound = automationExecutionJournal?.authorizeLibrary(executionId, libraryId);
          const transitioned = automationExecutionJournal?.transitionLibraryContext({
            executionId,
            libraryId,
            ...(displayName === undefined ? {} : { displayName }),
            expectedRevision,
            authorizationSource,
          });
          if (transitioned === undefined || transitioned.libraryId !== libraryId) {
            throw new Error('The automation execution could not bind the created library.');
          }
          if (bound === undefined) {
            throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_CONTEXT_CONFLICT');
          }
          rememberOpenedLibrary(boundLibrary.libraryPath, boundLibrary.displayName, boundLibrary.libraryId);
          await notifyLibraryOpenedSideEffects({
            libraryId: boundLibrary.libraryId,
            libraryDirectory: boundLibrary.libraryPath,
          });
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId: boundLibrary.libraryId,
              displayName: boundLibrary.displayName,
              displayPath: boundLibrary.libraryPath,
            },
          });
        },
      },
      undoGroupHandler: {
        create: ({ executionId, libraryId }) => {
          if (!automationExecutionJournal) {
            throw new Error('The automation execution journal is unavailable.');
          }
          const group = automationExecutionJournal.createUndoGroup({ executionId, libraryId });
          return { undoGroupId: group.undoGroupId };
        },
        append: ({ undoGroupId, item }) => {
          if (!automationExecutionJournal) {
            throw new Error('The automation execution journal is unavailable.');
          }
          const group = automationExecutionJournal.appendUndoGroupItems(undoGroupId, [item]);
          if (!group) {
            throw new Error(`Undo group ${undoGroupId} was not found while appending recovery items.`);
          }
        },
        complete: ({ undoGroupId, status, failureReason }) => {
          if (!automationExecutionJournal) {
            throw new Error('The automation execution journal is unavailable.');
          }
          const group = automationExecutionJournal.completeUndoGroup(undoGroupId, { status, failureReason });
          if (!group) {
            throw new Error(`Undo group ${undoGroupId} was not found while completing the group.`);
          }
        },
      },
      executionStatusHandler: {
        getStatus: (executionId) => {
          const record = automationExecutionJournal?.get(executionId);
          if (!record) return undefined;
          return {
            projection: projectAutomationExecutionStatus(record),
            source: record.source,
          };
        },
      },
    },
  );
  scriptRuntimeSupervisor = new ScriptRuntimeSupervisor({
    modulePath: path.join(__dirname, 'script_runtime_utility.js'),
    fork: (modulePath) => utilityProcess.fork(modulePath, [], {
      serviceName: 'Serpent Script Runtime',
      stdio: 'pipe',
    }),
    logger,
  });
  const executePluginHostCommand: PluginRuntimeHostCommandHandler = async (commandId, input, context) => {
    const gateway = automationCommandGateway;
    if (gateway === undefined) throw new Error('Automation Gateway is unavailable.');
    const cause = validatePluginCauseChain(context.causeChain);
    if (!cause.ok) {
      throw new Error(cause.message);
    }
    const resolvedTarget = resolvePluginHostCommandLibraryId({
      commandId,
      libraryId: context.libraryId,
      ...(context.targetLibraryId === undefined ? {} : { targetLibraryId: context.targetLibraryId }),
    });
    if (!resolvedTarget.ok) {
      throw new Error(resolvedTarget.message);
    }
    const activeInstance = pluginActivationCoordinator?.findActiveInstance(context.instanceId);
    if (activeInstance === undefined) {
      throw new Error('The plugin instance is no longer active.');
    }
    let boundLibraryId = resolvedTarget.libraryId;
    if (boundLibraryId !== null) {
      if (activeInstance.instanceScope === 'library'
        && activeInstance.activationLibraryId !== boundLibraryId) {
        throw new Error('A library-scoped plugin cannot target another library.');
      }
      const libraries = await workerClient?.request({ type: 'library.list' });
      const libraryIsOpen = libraries?.ok === true
        && libraries.type === 'library.list'
        && libraries.libraries.some((library) => library.libraryId === boundLibraryId);
      if (!libraryIsOpen) {
        if (pluginHostCommandRequiresBoundLibrary(commandId)) {
          throw new Error('The plugin command target library is not open.');
        }
        boundLibraryId = null;
      }
    }
    const executionId = context.targetLibraryId === undefined || boundLibraryId === null
      ? context.instanceId
      : `${context.instanceId}:${boundLibraryId}`;
    pluginAutomationContexts.set(executionId, {
      executionId,
      source: 'plugin',
      libraryId: boundLibraryId,
      grantedCapabilities: automationCapabilitiesFromPluginPermissions(context.permissions),
      pluginId: context.pluginId,
      pluginInstanceId: context.instanceId,
    });
    const commandInput = commandId === 'asset.search'
      ? normalizeAutomationAssetSearchInput(input)
      : input;
    if (commandInput === undefined) {
      throw new Error('Invalid search query.');
    }
    const result = await gateway.execute({
      apiVersion: AUTOMATION_API_VERSION,
      commandId,
      executionId,
      input: commandInput,
    });
    if (!result.ok) {
      // Serpent-8b5b.2: plugin host commands are never critical; a challenge
      // outcome is mapped defensively to a gateway failure.
      const failure = 'challenge' in result && result.challenge !== undefined
        ? { code: 'AUTOMATION_CHALLENGE_REQUIRED', message: 'Dangerous operation requires agent confirmation.' }
        : (result as { error: { code: string; message: string } }).error;
      logger?.error('plugin.host-command.gateway-failed', new Error(failure.message ?? failure.code), {
        instanceId: context.instanceId,
        pluginId: context.pluginId,
        commandId,
        errorCode: failure.code,
      });
      throw new PluginHostCommandError(failure.code, failure.message ?? failure.code);
    }
    return result.result;
  };
  const pluginCrashAttributionSessionId = randomUUID();
  const pluginCrashAttributionStore = new PluginCrashAttributionStore(app.getPath('userData'));
  const resolvePluginDisplayNameForCrash = async (crash: {
    pluginId: string;
    packageHash: string;
    libraryDirectory: string;
  }): Promise<string> => {
    if (pluginPackageManager === undefined) return crash.pluginId;
    try {
      const [userPkgs, libPkgs] = await Promise.all([
        pluginPackageManager.listInstalled({ scope: 'user', integrity: 'metadata' }),
        crash.libraryDirectory && crash.libraryDirectory !== '__serpent_global_runtime__'
          ? pluginPackageManager.listInstalled({
            scope: 'library',
            libraryDirectory: crash.libraryDirectory,
            integrity: 'metadata',
          })
          : Promise.resolve([]),
      ]);
      const match = [...userPkgs, ...libPkgs].find((entry) => entry.status === 'valid'
        && entry.package.lock.pluginId === crash.pluginId
        && entry.package.lock.packageHash === crash.packageHash);
      return match?.status === 'valid' ? match.package.manifest.name : crash.pluginId;
    } catch {
      return crash.pluginId;
    }
  };
  const recordPluginRuntimeCrash = (crash: {
    instanceId: string;
    libraryId: string;
    libraryDirectory: string;
    pluginId: string;
    packageHash: string;
    failureCode: string;
  }): void => {
    pluginInputCaptureBroker?.releaseForInstance(crash.instanceId, 'plugin-crashed');
    void resolvePluginDisplayNameForCrash(crash)
      .then((pluginName) => pluginCrashAttributionStore.record({
        pluginId: crash.pluginId,
        pluginName,
        libraryId: crash.libraryId,
        packageHash: crash.packageHash,
        failureCode: crash.failureCode,
        sessionId: pluginCrashAttributionSessionId,
      }))
      .catch((error) => {
        logger?.error('plugin.runtime.crash-attribution', error, crash);
      });
    void pluginPackageManager?.recordRuntimeCrash({
      libraryId: crash.libraryId,
      libraryDirectory: crash.libraryDirectory,
      pluginId: crash.pluginId,
      packageHash: crash.packageHash,
      failureCode: crash.failureCode,
    }).catch((error) => {
      logger?.error('plugin.runtime.crash-record', error, crash);
    });
  };
  const pluginStorageStore = new PluginStorageStore(app.getPath('userData'));
  const pluginSettingsStore = new PluginSettingsStore(app.getPath('userData'));
  const pluginMcpExposureStore = new PluginMcpExposureStore(app.getPath('userData'));
  await pluginMcpExposureStore.load();
  const executePluginStorage: PluginRuntimeStorageHandler = async (input) => {
    if (
      input.operation === 'asset-data-get'
      || input.operation === 'asset-data-set'
      || input.operation === 'asset-data-delete'
      || input.operation === 'asset-data-list'
    ) {
      const needsWrite = input.operation === 'asset-data-set' || input.operation === 'asset-data-delete';
      const requiredPermission = needsWrite ? 'storage.write' : 'storage.read';
      if (!input.context.permissions.includes(requiredPermission)) {
        throw new PluginStorageStoreError(
          'PLUGIN_STORAGE_PERMISSION',
          `This plugin did not declare the ${requiredPermission} permission.`,
        );
      }
      if (input.context.libraryId === '__serpent_global_runtime__') {
        throw new PluginStorageStoreError(
          'PLUGIN_STORAGE_INVALID',
          'Per-asset plugin data is scoped to a library instance.',
        );
      }
      if (input.assetId === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'This asset data operation requires an assetId.');
      }
      const client = workerClient;
      if (client === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Library worker is unavailable.');
      }
      if (input.operation === 'asset-data-list') {
        const res = await client.request({
          type: 'plugin.asset-data.list',
          libraryId: input.context.libraryId,
          assetId: input.assetId,
          pluginId: input.context.pluginId,
        });
        if (!res.ok || res.type !== 'plugin.asset-data.keys') {
          throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to list plugin asset data keys.');
        }
        return { keys: res.keys };
      }
      if (input.key === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'This asset data operation requires a key.');
      }
      if (input.operation === 'asset-data-get') {
        const res = await client.request({
          type: 'plugin.asset-data.get',
          libraryId: input.context.libraryId,
          assetId: input.assetId,
          pluginId: input.context.pluginId,
          key: input.key,
        });
        if (!res.ok || res.type !== 'plugin.asset-data.value') {
          throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to read plugin asset data.');
        }
        return { value: res.value };
      }
      if (input.operation === 'asset-data-delete') {
        const res = await client.request({
          type: 'plugin.asset-data.delete',
          libraryId: input.context.libraryId,
          assetId: input.assetId,
          pluginId: input.context.pluginId,
          key: input.key,
        });
        if (!res.ok || res.type !== 'plugin.asset-data.deleted') {
          throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to delete plugin asset data.');
        }
        return { deleted: res.deleted };
      }
      const res = await client.request({
        type: 'plugin.asset-data.set',
        libraryId: input.context.libraryId,
        assetId: input.assetId,
        pluginId: input.context.pluginId,
        key: input.key,
        value: input.value,
      });
      if (!res.ok || res.type !== 'plugin.asset-data.written') {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to save plugin asset data.');
      }
      return { ok: true };
    }
    try {
      return await pluginStorageStore.execute({
        operation: input.operation,
        scope: input.scope ?? 'library',
        pluginId: input.context.pluginId,
        libraryId: input.context.libraryId,
        libraryDirectory: input.context.libraryDirectory,
        permissions: input.context.permissions,
        ...(input.key === undefined ? {} : { key: input.key }),
        ...(input.documentId === undefined ? {} : { documentId: input.documentId }),
        ...(input.value === undefined ? {} : { value: input.value }),
      });
    } catch (error) {
      if (error instanceof PluginStorageStoreError) throw error;
      throw error;
    }
  };
  const resolvePluginJobTargetLibrary = async (input: {
    instanceId: string;
    requestedTargetLibraryId?: string;
    ambientLibraryId: string;
  }): Promise<{ record: NonNullable<ReturnType<PluginActivationCoordinator['findActiveInstance']>>; libraryId: string }> => {
    const coordinator = pluginActivationCoordinator;
    const client = workerClient;
    if (coordinator === undefined || client === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const record = coordinator.findActiveInstance(input.instanceId);
    if (record === undefined) {
      throw Object.assign(new Error('The plugin instance is no longer active.'), { code: 'INSTANCE_GONE' });
    }
    if (record.instanceScope === 'global' && input.requestedTargetLibraryId === undefined) {
      throw Object.assign(
        new Error('Global plugin jobs require an explicit open target library.'),
        { code: 'JOB_TARGET_REQUIRED' },
      );
    }
    const candidate = input.requestedTargetLibraryId ?? input.ambientLibraryId;
    const parsedTarget = pluginTargetLibraryIdSchema.safeParse(candidate);
    if (!parsedTarget.success) {
      throw Object.assign(new Error('The plugin job target library is invalid.'), { code: 'JOB_TARGET_INVALID' });
    }
    if (record.instanceScope === 'library' && record.activationLibraryId !== parsedTarget.data) {
      throw Object.assign(
        new Error('A library-scoped plugin cannot target another library.'),
        { code: 'JOB_TARGET_SCOPE_VIOLATION' },
      );
    }
    const libraries = await client.request({ type: 'library.list' });
    if (!libraries.ok || libraries.type !== 'library.list'
      || !libraries.libraries.some((library) => library.libraryId === parsedTarget.data)) {
      throw Object.assign(new Error('The plugin job target library is not open.'), { code: 'JOB_TARGET_NOT_OPEN' });
    }
    return { record, libraryId: parsedTarget.data };
  };
  const handlePluginJobEnqueue: PluginRuntimeJobEnqueueHandler = async (input) => {
    const client = workerClient;
    if (client === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const { record, libraryId } = await resolvePluginJobTargetLibrary({
      instanceId: input.instanceId,
      requestedTargetLibraryId: input.targetLibraryId,
      ambientLibraryId: input.context.libraryId,
    });
    const coordinator = pluginActivationCoordinator;
    if (coordinator === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const validated = coordinator.validateJobEnqueue({
      instanceId: input.instanceId,
      handlerId: input.handlerId,
      ...(input.recoveryStrategy === undefined ? {} : { recoveryStrategy: input.recoveryStrategy }),
    });
    if (!validated.ok) {
      throw Object.assign(new Error(validated.message), { code: validated.code });
    }
    const result = await client.request({
      type: 'plugin.jobs.enqueue',
      libraryId,
      ownerPluginId: input.context.pluginId,
      ownerPackageHash: input.context.packageHash,
      ownerPluginInstanceId: input.instanceId,
      ownerScope: record.instanceScope,
      ownerLibraryId: libraryId,
      pluginHandlerId: input.handlerId,
      payload: input.payload,
      recoveryStrategy: validated.recoveryStrategy,
    });
    if (!result.ok || result.type !== 'plugin.jobs.enqueued') {
      throw Object.assign(
        new Error(result.ok ? 'Plugin job enqueue returned an unexpected result.' : result.error.reason),
        { code: result.ok ? 'JOB_ENQUEUE_FAILED' : result.error.code },
      );
    }
    pluginJobScheduler?.tick(libraryId);
    return { jobId: result.job.jobId };
  };
  const handlePluginJobProgress: PluginRuntimeJobProgressHandler = async (input) => {
    const client = workerClient;
    if (client === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const { record, libraryId: targetLibraryId } = await resolvePluginJobTargetLibrary({
      instanceId: input.instanceId,
      requestedTargetLibraryId: input.targetLibraryId,
      ambientLibraryId: input.context.libraryId,
    });
    const result = await client.request({
      type: 'plugin.jobs.report-progress',
      libraryId: targetLibraryId,
      jobId: input.jobId,
      ownerPluginId: input.context.pluginId,
      ownerPackageHash: input.context.packageHash,
      ownerPluginInstanceId: input.instanceId,
      ownerScope: record.instanceScope,
      ownerLibraryId: targetLibraryId,
      ...input.progress,
    });
    if (!result.ok || result.type !== 'plugin.jobs.completed') {
      throw Object.assign(
        new Error(result.ok ? 'Plugin job progress returned an unexpected result.' : result.error.reason),
        { code: result.ok ? 'JOB_PROGRESS_FAILED' : result.error.code },
      );
    }
  };
  const handlePluginJobControl: PluginRuntimeJobControlHandler = async (input) => {
    const client = workerClient;
    const coordinator = pluginActivationCoordinator;
    if (client === undefined || coordinator === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const { record, libraryId } = await resolvePluginJobTargetLibrary({
      instanceId: input.instanceId,
      requestedTargetLibraryId: input.targetLibraryId,
      ambientLibraryId: input.context.libraryId,
    });
    const listed = await client.request({ type: 'plugin.jobs.list', libraryId });
    if (!listed.ok || listed.type !== 'plugin.jobs.listed') {
      throw Object.assign(new Error('The plugin job list could not be read.'), { code: 'JOB_LIST_FAILED' });
    }
    const job = listed.jobs.find((candidate) => candidate.jobId === input.jobId);
    const owner = {
      pluginId: record.pluginId,
      packageHash: record.packageHash,
      pluginInstanceId: record.instanceId,
      scope: record.instanceScope,
      libraryId,
    } as const;
    const ownsJob = job !== undefined && (input.action === 'retry'
      ? pluginJobOwnerCanRetry(job, owner)
      : pluginJobOwnerMatches(job, owner));
    if (!ownsJob) {
      throw Object.assign(new Error('The plugin does not own this job.'), { code: 'JOB_OWNERSHIP_MISMATCH' });
    }
    const capabilities = {
      handlerId: job.pluginHandlerId,
      resumable: job.recoveryStrategy === 'checkpoint',
      ...(job.checkpoint?.version === undefined ? { checkpointVersion: 'v1' } : { checkpointVersion: job.checkpoint.version }),
    } as const;
    const requestOwner = {
      ownerPluginId: record.pluginId,
      ownerPackageHash: record.packageHash,
      ownerPluginInstanceId: record.instanceId,
      ownerScope: record.instanceScope,
      ownerLibraryId: libraryId,
    } as const;
    let result: Awaited<ReturnType<typeof client.request>>;
    switch (input.action) {
      case 'cancel':
        result = await client.request({ type: 'plugin.jobs.cancel', libraryId, jobId: input.jobId, ...requestOwner, reason: input.reason });
        break;
      case 'pause':
        if (input.checkpoint === undefined) {
          throw Object.assign(new Error('Pausing a plugin job requires a checkpoint.'), { code: 'CHECKPOINT_REQUIRED' });
        }
        result = await client.request({
          type: 'plugin.jobs.pause', libraryId, jobId: input.jobId, ...requestOwner,
          capabilities,
          checkpoint: input.checkpoint,
        });
        break;
      case 'resume':
        result = await client.request({ type: 'plugin.jobs.resume', libraryId, jobId: input.jobId, ...requestOwner, capabilities });
        break;
      case 'retry':
        result = await client.request({ type: 'plugin.jobs.retry', libraryId, jobId: input.jobId, ...requestOwner, retryInput: input.retryInput });
        break;
    }
    if (!result.ok || !('job' in result)) {
      throw Object.assign(new Error(result.ok ? 'Plugin job control returned an unexpected result.' : result.error.reason), {
        code: result.ok ? 'JOB_CONTROL_FAILED' : result.error.code,
      });
    }
    if ((input.action === 'cancel' || input.action === 'pause') && result.job !== null) {
      if (record.mode === 'restricted') pluginRuntimeSupervisor?.signalJob(record.instanceId, input.jobId, input.action, input.reason);
      else pluginTrustedRuntimeSupervisor?.signalJob(record.instanceId, input.jobId, input.action, input.reason);
    }
    if (input.action === 'resume' || input.action === 'retry') pluginJobScheduler?.tick(libraryId);
    return { job: result.job };
  };
  const onPluginInstanceActivated = (input: { libraryId: string }): void => {
    pluginJobScheduler?.tick(input.libraryId);
  };
  const handlePluginInputCaptureStart: PluginRuntimeInputCaptureStartHandler = (input) => {
    if (pluginInputCaptureBroker === undefined) {
      return {
        ok: false,
        code: 'CAPTURE_UNAVAILABLE',
        message: 'Input capture is unavailable in this session.',
      };
    }
    return pluginInputCaptureBroker.start({
      ...input.options,
      instanceId: input.instanceId,
      pluginId: input.pluginId,
      libraryId: input.libraryId,
      permissions: input.permissions,
    });
  };
  pluginInputCaptureBroker = new PluginInputCaptureBroker({
    onStart: () => {
      publishPluginInputCaptureSessionsToRenderer();
    },
    onEvent: (session, event) => {
      pluginRuntimeSupervisor?.deliverInputCaptureEvent(session.instanceId, session.sessionId, event);
      pluginTrustedRuntimeSupervisor?.deliverInputCaptureEvent(session.instanceId, session.sessionId, event);
    },
    onEnd: (session, reason) => {
      pluginRuntimeSupervisor?.endInputCapture(session.instanceId, session.sessionId, reason);
      pluginTrustedRuntimeSupervisor?.endInputCapture(session.instanceId, session.sessionId, reason);
      publishPluginInputCaptureSessionsToRenderer();
    },
  });
  pluginRuntimeSupervisor = new PluginRuntimeSupervisor({
    modulePath: path.join(__dirname, 'plugin_standard_host.js'),
    fork: (modulePath) => utilityProcess.fork(modulePath, [], {
      serviceName: 'Serpent Plugin Standard Host',
      stdio: 'pipe',
    }),
    executeHostCommand: executePluginHostCommand,
    executeStorage: executePluginStorage,
    handleJobEnqueue: handlePluginJobEnqueue,
    handleJobProgress: handlePluginJobProgress,
    handleJobControl: handlePluginJobControl,
    handleInputCaptureStart: handlePluginInputCaptureStart,
    handleInputCaptureRelease: (instanceId, sessionId) => {
      pluginInputCaptureBroker?.release(sessionId);
    },
    onInstanceDeactivated: (instanceId) => {
      pluginInputCaptureBroker?.releaseForInstance(instanceId, 'plugin-deactivated');
    },
    onInstanceCrashed: ({ instanceId, failureCode }) => {
      pluginActivationCoordinator?.onInstanceCrashed({ instanceId, failureCode });
    },
    onCrash: recordPluginRuntimeCrash,
    onInstanceActivated: onPluginInstanceActivated,
    logger,
  });
  pluginTrustedRuntimeSupervisor = new PluginTrustedRuntimeSupervisor({
    modulePath: path.join(__dirname, 'plugin_trusted_host.js'),
    fork: (modulePath) => utilityProcess.fork(modulePath, [], {
      serviceName: 'Serpent Plugin Trusted Host',
      stdio: 'pipe',
    }),
    executeHostCommand: executePluginHostCommand,
    executeStorage: executePluginStorage,
    handleJobEnqueue: handlePluginJobEnqueue,
    handleJobProgress: handlePluginJobProgress,
    handleJobControl: handlePluginJobControl,
    handleInputCaptureStart: handlePluginInputCaptureStart,
    handleInputCaptureRelease: (instanceId, sessionId) => {
      pluginInputCaptureBroker?.release(sessionId);
    },
    onInstanceDeactivated: (instanceId) => {
      pluginInputCaptureBroker?.releaseForInstance(instanceId, 'plugin-deactivated');
    },
    onInstanceCrashed: ({ instanceId, failureCode }) => {
      pluginActivationCoordinator?.onInstanceCrashed({ instanceId, failureCode });
    },
    onInstanceActivated: onPluginInstanceActivated,
    onCrash: recordPluginRuntimeCrash,
    logger,
  });
  const pluginCompatibility = currentPluginCompatibilityPlatform();
  const nodeAbi = Number(process.versions.modules);
  if (pluginCompatibility === undefined || !Number.isSafeInteger(nodeAbi) || nodeAbi <= 0) {
    logger.error('plugin.platform', new Error('This platform cannot run the plugin package manager.'), {
      platform: process.platform,
      arch: process.arch,
      nodeAbi: process.versions.modules,
    });
  } else {
    pluginPackageManager = new PluginPackageManager({
      userDataDirectory: app.getPath('userData'),
      deviceId: await loadOrCreatePluginDeviceId(app.getPath('userData')),
      serpentVersion: app.getVersion(),
      pluginApiVersion: PLUGIN_API_VERSION,
      ...pluginCompatibility,
      nodeAbi,
      logger,
      onDeviceStateRecovered: () => {
        pendingPluginDeviceStateRecoveryNotice = true;
      },
    });
    pluginActivationCoordinator = new PluginActivationCoordinator({
      packageManager: pluginPackageManager,
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      globalRuntimeContext: {
        libraryId: '__serpent_global_runtime__',
        libraryDirectory: app.getPath('userData'),
      },
      contributions: createContributionRegistry(),
      providers: createPluginProviderRegistry(),
      compatibility: {
        serpentVersion: app.getVersion(),
        pluginApiVersion: PLUGIN_API_VERSION,
        ...pluginCompatibility,
        nodeAbi,
      },
      pausePluginJobs: async ({ libraryId, owners }) => {
        const client = workerClient;
        if (client === undefined) return;
        const result = await client.request({
          type: 'plugin.jobs.pause-owners',
          libraryId,
          owners,
          errorCode: 'PLUGIN_INSTANCE_INACTIVE',
          errorDetail: 'The plugin instance is no longer active.',
        });
        if (!result.ok) {
          throw new Error(result.error.reason);
        }
      },
      onInstanceActivated: ({ libraryId }) => {
        pluginJobScheduler?.tick(libraryId);
      },
      onContributionsRegistered: ({ libraryId }) => {
        void pluginProviderScheduler?.materializeLibrary(libraryId).catch((error) => {
          logger?.error('plugin.providers.materialize', error, { libraryId });
        });
        embeddedMcpServer?.notifyToolsChanged();
        void syncPluginThumbnailExtensions().catch((error) => {
          logger?.error('plugin.thumbnail-extensions', error, { libraryId });
        });
      },
      onProvidersChanged: () => {
        void syncPluginThumbnailExtensions().catch((error) => {
          logger?.error('plugin.thumbnail-extensions', error);
        });
      },
      onActivationFailed: (failure) => {
        void pluginCrashAttributionStore.record({
          pluginId: failure.pluginId,
          pluginName: failure.pluginName,
          libraryId: failure.libraryId,
          packageHash: failure.packageHash,
          failureCode: failure.failureCode,
          reason: 'startup-failed',
          sessionId: pluginCrashAttributionSessionId,
        }).catch((error) => {
          logger?.error('plugin.activation.crash-attribution', error, failure);
        });
      },
      logger,
    });
    pluginMcpToolProvider = new PluginMcpToolProvider({
      activationCoordinator: pluginActivationCoordinator,
      exposureStore: pluginMcpExposureStore,
    });
    pluginJobScheduler = new PluginJobScheduler({
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      requestWorker: async (command) => {
        const client = workerClient;
        if (client === undefined) return { ok: false };
        const result = await client.request(command);
        if (!result.ok) return { ok: false };
        if (result.type === 'plugin.jobs.claimed') {
          return { ok: true, type: result.type, job: result.job };
        }
        if (result.type === 'plugin.jobs.completed') {
          return { ok: true, type: result.type, job: result.job };
        }
        return { ok: false };
      },
      resolveInstances: (libraryId) => {
        const coordinator = pluginActivationCoordinator;
        if (coordinator === undefined) return [];
        const bindings = coordinator.listActiveInstances(libraryId);
        const standard = pluginRuntimeSupervisor?.listActiveInstances(libraryId) ?? [];
        const trusted = pluginTrustedRuntimeSupervisor?.listActiveInstances(libraryId) ?? [];
        return bindings.map((binding) => {
          const source = binding.mode === 'restricted'
            ? standard.find((item) => item.instanceId === binding.instanceId)
            : trusted.find((item) => item.instanceId === binding.instanceId);
          return {
            ...binding,
            activated: source?.activated ?? false,
          };
        });
      },
      logger,
    });
    pluginProviderScheduler = new PluginProviderScheduler({
      coordinator: pluginActivationCoordinator,
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      requestWorker: async (command) => {
        const client = workerClient;
        if (client === undefined) return { ok: false };
        const result = await client.request(command);
        if (!result.ok) return { ok: false };
        if (result.type === 'asset.list') {
          return { ok: true, type: result.type, assets: result.assets };
        }
        if (result.type === 'plugin.derived-fields.materialized') {
          return {
            ok: true,
            type: result.type,
            writtenCount: result.writtenCount,
            fieldKey: result.fieldKey,
          };
        }
        if (result.type === 'asset.search.result') {
          return {
            ok: true,
            type: result.type,
            items: result.items,
            total: result.total,
            offset: result.offset,
            snippets: result.snippets,
          };
        }
        return { ok: false };
      },
      logger,
    });
    workerClient.onPluginMediaProviderRequest(async (input) => {
      const scheduler = pluginProviderScheduler;
      if (scheduler === undefined) {
        return {
          status: 'native-fallback',
          assetId: input.assetId,
          kind: input.kind,
          errorCode: 'PLUGIN_PROVIDER_UNAVAILABLE',
        };
      }
      try {
        return await scheduler.resolveMediaProvider(input);
      } catch (error) {
        logger?.error('plugin.media-provider.request', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
          kind: input.kind,
        });
        return {
          status: 'native-fallback',
          assetId: input.assetId,
          kind: input.kind,
          errorCode: 'PLUGIN_PROVIDER_FAILED',
        };
      }
    });
  }
  if (!automationExecutionJournal || !automationCommandGateway || !workerClient || !logger) {
    throw new Error('Embedded MCP server requires journal, gateway, worker, and logger.');
  }
  try {
    embeddedMcpServer = new EmbeddedMcpServer({
      userDataPath: app.getPath('userData'),
      journal: automationExecutionJournal,
      gateway: automationCommandGateway,
      workerClient,
      logger,
      getPluginTools: () => pluginMcpToolProvider,
      permissionPolicyStore: mcpPermissionPolicyStore,
      permissionBroker: mcpPermissionBroker,
      scriptRunner: () => (
        scriptRuntimeSupervisor !== undefined
        && mcpScriptApprovalBroker !== undefined
        && automationExecutionJournal !== undefined
        && automationCommandGateway !== undefined
        && workerClient !== undefined
          ? createMainMcpScriptRunner({
            workerClient,
            journal: automationExecutionJournal,
            gateway: automationCommandGateway,
            runtime: scriptRuntimeSupervisor,
            approvalBroker: mcpScriptApprovalBroker,
            getDesktopState: () => desktopUserStateStore.get(),
            logger,
          })
          : undefined
      ),
      // Serpent-fmbr: MCP operations speak through the SAME human-facing toasts
      // as manual operations — the renderer composes them from the structured
      // result. No separate "MCP client completed X" notification system.
      onCommandCompleted: ({ commandId, result }) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (commandId === 'mcp.script.run') return;
        mainWindow.webContents.send(COMMAND_COMPLETED_CHANNEL, { commandId, result });
      },
    });
    embeddedMcpServer.onSnapshot((snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        const validatedSnapshot = mcpSettingsSnapshotSchema.parse(snapshot);
        mainWindow.webContents.send(MCP_SETTINGS_EVENT_CHANNEL, validatedSnapshot);
      }
    });
  } catch (error) {
    // Serpent review: an unrecoverable MCP construction failure (e.g. the
    // credential pepper ACL cannot be restricted on Windows) must disable the
    // MCP service, never the whole app — the settings IPC answers
    // MCP_SETTINGS_UNAVAILABLE while embeddedMcpServer stays undefined.
    embeddedMcpInitializationFailure = error instanceof McpCredentialStoreError ? error : undefined;
    logger?.error('mcp.embedded-server.construction-failed', error);
  }
  ipcMain.handle(MCP_SETTINGS_REQUEST_CHANNEL, async (event, input: unknown) => {
    const server = embeddedMcpServer;
    const response = (value: unknown) => mcpSettingsResponseSchema.parse(value);
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info('mcp.settings', 'Rejected MCP settings request.', { code: 'unauthorized_sender' });
      return response({ ok: false, code: 'unauthorized_sender', message: 'The MCP settings request sender is not authorized.' });
    }
    if (!server) {
      const failure = embeddedMcpInitializationFailure;
      logger?.info('mcp.settings', 'MCP service is unavailable after initialization failed.', {
        code: failure?.code ?? 'MCP_SETTINGS_UNAVAILABLE',
        ...(failure?.systemCode === undefined ? {} : { systemCode: failure.systemCode }),
      });
      return response({
        ok: false,
        code: failure?.code ?? 'MCP_SETTINGS_UNAVAILABLE',
        message: failure?.message ?? 'MCP settings are unavailable.',
        ...(failure === undefined ? {} : {
          details: {
            filePath: failure.filePath,
            ...(failure.systemCode === undefined ? {} : { systemCode: failure.systemCode }),
            ...(failure.recoveryCode === undefined ? {} : { recoveryCode: failure.recoveryCode }),
          },
        }),
      });
    }
    const parsed = mcpSettingsRequestSchema.safeParse(input);
    if (!parsed.success) {
      return response({ ok: false, code: 'MCP_INVALID_REQUEST', message: 'The MCP settings request is invalid.', snapshot: server.snapshot() });
    }
    const request: McpSettingsRequest = parsed.data;
    try {
      if (request.type === 'get') return response({ ok: true, snapshot: server.snapshot() });
      if (request.type === 'set-auto-start') return response({ ok: true, snapshot: await server.setAutoStart(request.enabled) });
      if (request.type === 'set-access-mode') {
        if (request.mode === 'full-access') {
          const credential = server.snapshot().credentials.find(
            (candidate) => candidate.credentialId === request.credentialId,
          );
          if (credential === undefined || credential.revokedAt !== null) {
            return response({
              ok: false,
              code: 'MCP_CLIENT_UNAUTHORIZED',
              message: 'The MCP client credential is unavailable.',
              snapshot: server.snapshot(),
            });
          }
          if (!(await confirmEnableAllMcpPermissions(credential.label))) {
            return response({
              ok: false,
              code: 'MCP_PERMISSION_CONFIRMATION_CANCELLED',
              message: 'The permission change was cancelled.',
              snapshot: server.snapshot(),
            });
          }
        }
        return response({ ok: true, snapshot: await server.setAccessMode(request.credentialId, request.mode) });
      }
      if (request.type === 'set-port') return response({ ok: true, snapshot: await server.setPort(request.port) });
      if (request.type === 'start') return response({ ok: true, snapshot: await server.start() });
      if (request.type === 'stop') return response({ ok: true, snapshot: await server.stop() });
      if (request.type === 'enable') return response({ ok: true, snapshot: await server.setEnabled(request.enabled) });
      if (request.type === 'revoke-credential') {
        return response({ ok: true, snapshot: await server.revokeCredential(request.credentialId) });
      }
      if (request.type === 'rename-credential') {
        return response({ ok: true, snapshot: server.renameCredential(request.credentialId, request.label) });
      }
      if (request.type === 'copy-agent-connection') {
        const copied = await server.copyAgentConnection(request.credentialId, request.format);
        clipboard.writeText(copied.connectionText);
        return response({
          ok: true,
          copied: true,
          credentialId: copied.credentialId,
          snapshot: copied.snapshot,
        });
      }
      const config = await server.createClientConfig(request.input.format, request.input.label);
      clipboard.writeText(config.connectionText);
      return response({ ok: true, copied: true, credentialId: config.credentialId, snapshot: config.snapshot });
    } catch (error) {
      const code = error instanceof EmbeddedMcpServerError ? error.code : 'MCP_SERVER_START_FAILED';
      logger?.error('mcp.settings', error, { code });
      return response({
        ok: false,
        code,
        message: error instanceof EmbeddedMcpServerError ? error.message : 'The MCP operation failed.',
        snapshot: server.snapshot(),
      });
    }
  });
  // Seed default bundled official plugins once into user scope before global plugin activation.
  if (
    pluginPackageManager !== undefined
    && (process.env.SERPENT_E2E !== '1' || process.env.SERPENT_E2E_SEED_BUNDLED_PLUGINS === '1')
  ) {
    await seedBundledPlugins({
      bundledDirectory: resolveBundledPluginsDirectory({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      }),
      stateFilePath: path.join(app.getPath('userData'), 'plugins', 'bundled-plugins-seeded.json'),
      manager: pluginPackageManager,
      logger,
    });
  }

  // Global user-scoped plugins have an application lifetime and must be set up
  // before recent-library restore, including when no library can be reopened.
  await pluginActivationCoordinator?.refreshGlobal();
  workerClient.onAssetsChanged(publishAssetChange);
  workerClient.onAssetsImported(publishAssetsImported);
  workerClient.onLibraryChanged(publishLibraryChanged);
  workerClient.onProgress(publishProgress);
  workerClient.onAiProgress(publishAiProgress);
  workerClient.onAiAnalysisCompleted(publishAiCompleted);
  workerClient.onAiContentCleared(publishAiCleared);
  // 视频 contact sheet / 模型缩略图就绪 = 自动分析的视觉输入边界；导入时
  // 入队可能与该媒体队列竞争，输入就绪时重入队该资产（worker 去重已排队/
  // 运行中/已分析）。8-09 WIP 恢复：worker 解析事件但此前 main 无消费者。
  workerClient.onAiInputReady((event) => {
    void enqueueAutoAnalyzeAfterImport(event.libraryId, [event.assetId]);
  });

  // Serpent-bfsb 后续：自动同步调度器。打开同步资源库后自动绑定并开启
  // （见 handleLibraryRequest 的 sync.open-remote-library.request 成功分支）；
  // 本地资产变更 5 秒防抖后自动同步；轮询间隔只用于检查云端。
  syncAutoScheduler = new SyncAutoScheduler({
    workerClient,
    deviceId: () => syncDeviceId(),
    readBindings: () => readSyncBindings() as unknown as Record<string, SyncBindingLike>,
    writeBindings: (bindings) => writeSyncBindings(bindings as unknown as Record<string, SyncBindingRecord>),
    resolveCredentials: (serverId) => resolveSyncServerCredentials(serverId),
    isManualSyncActive: (libraryId) => manualSyncRuns.has(libraryId),
    logger,
  });
  syncAutoScheduler.start();

  // Serpent-85a9b0：生产启动自动打开上次使用的资源库（记住上次打开的库与
  // 文件夹——库打开后 renderer 的 browser-session 会恢复上次浏览的文件夹）。
  // 打开失败（丢失/断开/不兼容）只记日志、回退 idle，不阻塞用户从切换器
  // 另选库；E2E 隔离重启测试由 recentLibraryAutoOpenEnabled 显式门控。
  const recentPath = recentLibraryAutoOpenEnabled()
    ? readActiveLibraryPath(recentLibraryPath(), (error) => {
        logger?.error("recent-library.read", error);
      })
    : null;
  if (recentPath) {
    const restored = await workerClient.request({
      type: "library.open",
      selectedLibraryPath: recentPath,
    });
    if (!restored.ok || restored.type !== "library.opened") {
      logger.info(
        "recent-library.unavailable",
        "The recent library could not be reopened.",
        {
          code: restored.ok ? "UNEXPECTED_RESULT" : restored.error.code,
          reason: restored.ok ? undefined : restored.error.reason,
        },
      );
    } else {
      // Startup restore bypasses handleLibraryRequest; still must activate plugins.
      // Await so contributions exist before the renderer shell lists menus/settings.
      await notifyLibraryOpenedSideEffects({
        libraryId: restored.library.libraryId,
        libraryDirectory: restored.library.libraryPath,
      });
      logger.info(
        "recent-library.restored",
        "Reopened the recent library and completed plugin activation request.",
        {
          libraryId: restored.library.libraryId,
        },
      );
    }
  }

  // Forward thumbnail events to the renderer
  workerClient.onThumbnailEvent((event) => {
    if (
      event.type === "asset.thumbnail.ready"
      || (event.type === "asset.thumbnail.batch-ready" && event.ready.length > 0)
    ) {
      // Cover-only video semantics skips a clip until its poster exists.
      // A ready cover is the cue to encode that clip; there is no frame-sampling fallback.
      embeddingTestIndex?.catchUp(event.libraryId);
    }
    if (
      event.type === "asset.thumbnail.ready" ||
      event.type === "asset.thumbnail.failed"
    ) {
      // Serpent-8ee170（第三轮纠偏）: a ready/failed thumbnail does not change a
      // source path, so it must not re-resolve drag descriptors. Re-priming on
      // every completion produced 304 background `media.get-asset-drag-infos`
      // requests in a pure browse profile; the first screen is warmed by the
      // browse response itself and anything else resolves on demand.
    }
    sendToLiveWebContents(mainWindow?.webContents, THUMBNAIL_CHANNEL, event);
  });

  // Register serpent:// custom protocol for serving thumbnail/preview artifacts.
  // The renderer uses serpent://preview/<libraryId>/<artifactId> URLs in <img> tags.
  // Main resolves the artifact path via Worker, reads the file, and returns bytes.
  protocol.handle("serpent", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === APP_ASSET_HOST) {
        // Bundled app assets (e.g. .hdr environment maps) that the packaged
        // renderer cannot fetch via file:// (three r185 loaders use fetch).
        // Whitelist + receipt verification live in src/main/app-assets.ts.
        const response = createAppAssetResponse({
          route: url.pathname,
          appPath: app.getAppPath(),
          isPackaged: app.isPackaged,
        });
        if (!response) {
          logger?.info(
            "serpent-protocol.app-asset-missing",
            "Rejected unknown or unverified app-asset route.",
            { route: url.pathname },
          );
          return new Response("App asset not found", { status: 404 });
        }
        return response;
      }
      if (url.hostname === PLUGIN_COMMUNITY_MEDIA_HOST) {
        const remoteUrl = url.searchParams.get("url");
        if (!remoteUrl) {
          return new Response("Missing community media URL", { status: 400 });
        }
        const media = await ensurePluginCommunityCatalogStore().loadMediaImage(remoteUrl);
        if (media === null) {
          return new Response("Community media not found", { status: 404 });
        }
        return new Response(new Uint8Array(media.bytes), {
          status: 200,
          headers: {
            "Content-Type": media.mimeType,
            "Cache-Control": "public, max-age=86400",
            ...(media.mimeType === "image/svg+xml"
              ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" }
              : {}),
          },
        });
      }
      if (url.hostname === "folder-cover") {
        const folderLibraryId = decodeURIComponent(url.pathname.replace(/^\/+/, "").split("/")[0] ?? "");
        const folderId = url.searchParams.get("folder") ?? "";
        if (
          !folderLibraryId
          || !folderId
          || folderId.length > 4096
          || folderLibraryId.includes("..")
          || folderId.includes("\0")
        ) {
          return new Response("Invalid folder cover", { status: 400 });
        }
        if (isLibraryMediaReadBlocked(folderLibraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        if (!workerClient) return new Response("Worker unavailable", { status: 503 });
        try {
          const resolved = await workerClient.request({
            type: "folder.cover.resolve",
            libraryId: folderLibraryId,
            folderId,
          });
          if (!resolved.ok || resolved.type !== "folder.cover.resolved") {
            return new Response("Folder cover not found", { status: 404 });
          }
          return await createArtifactResponse(
            resolved.absolutePath,
            resolved.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(folderLibraryId, request.signal),
              onStreamError: (error) =>
                logger?.error("serpent-protocol.folder-cover-stream", error, {
                  libraryId: folderLibraryId,
                }),
            },
          );
        } catch (error) {
          logger?.error("serpent-protocol.folder-cover-read", error, {
            libraryId: folderLibraryId,
          });
          return new Response("Folder cover unreadable", { status: 404 });
        }
      }
      if (
        url.hostname !== "preview" &&
        url.hostname !== "proxy" &&
        url.hostname !== "source" &&
        url.hostname !== "import-frame"
      ) {
        logger?.info(
          "serpent-protocol.invalid-host",
          "Rejected unsupported artifact protocol host.",
        );
        return new Response("Invalid serpent:// path", { status: 400 });
      }
      // Serpent-866c20：序列帧确认面板要在导入前预览候选帧。Renderer 只拿到
      // Main 自己发出的不透明 offerId 与帧号，真实路径由这里从候选清单解析——
      // 请求里永远不出现磁盘路径。
      if (url.hostname === "import-frame") {
        const frameParts = url.pathname.replace(/^\/+/, "").split("/");
        if (frameParts.length !== 3) {
          return new Response("Invalid frame path", { status: 400 });
        }
        const [rawOfferId, rawSequenceIndex, rawFrameNumber] = frameParts as [
          string,
          string,
          string,
        ];
        const sequenceIndex = Number(rawSequenceIndex);
        const frameNumber = Number(rawFrameNumber);
        if (
          !/^[A-Za-z0-9-]{1,64}$/.test(rawOfferId) ||
          !Number.isInteger(sequenceIndex) ||
          sequenceIndex < 0 ||
          !Number.isInteger(frameNumber) ||
          frameNumber < 0
        ) {
          return new Response("Invalid frame request", { status: 400 });
        }
        const pending = pendingImageSequenceOffers.get(rawOfferId);
        if (!pending || pending.expiresAt <= Date.now()) {
          return new Response("Import offer expired", { status: 404 });
        }
        const pendingFrame = resolvePendingImportFrame({
          sequences: pending.offer.sequences,
          sequenceIndex,
          frameNumber,
        });
        if (!pendingFrame) {
          return new Response("Frame not found", { status: 404 });
        }
        if (isLibraryMediaReadBlocked(pending.offer.libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        try {
          return await createArtifactResponse(
            pendingFrame.absolutePath,
            pendingFrame.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: request.signal,
              onStreamError: (error) =>
                logger?.error("serpent-protocol.import-frame-stream", error, {
                  sequenceIndex,
                  frameNumber,
                }),
            },
          );
        } catch (error) {
          logger?.error("serpent-protocol.import-frame-read", error, {
            sequenceIndex,
            frameNumber,
          });
          return new Response("Frame unreadable", { status: 404 });
        }
      }
      const parts = url.pathname.replace(/^\/+/, "").split("/");
      if (parts.length !== 2) {
        logger?.info(
          "serpent-protocol.invalid-path",
          "Rejected malformed artifact protocol URL.",
        );
        return new Response("Invalid URL format", { status: 400 });
      }
      const libraryId = parts[0]!;
      const artifactId = parts[1]!;
      if (
        !libraryId ||
        !artifactId ||
        libraryId.includes("..") ||
        artifactId.includes("..")
      ) {
        logger?.info(
          "serpent-protocol.invalid-identifiers",
          "Rejected malformed artifact identifiers.",
        );
        return new Response("Invalid identifiers", { status: 400 });
      }
      if (isLibraryMediaReadBlocked(libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }

      if (!workerClient) {
        logger?.error(
          "serpent-protocol.worker-unavailable",
          new Error("Library Worker is unavailable."),
        );
        return new Response("Worker unavailable", { status: 503 });
      }

      if (url.hostname === "source") {
        const sourceWorkerClient = workerClient;
        if (!sourceWorkerClient) {
          return new Response("Worker unavailable", { status: 503 });
        }
        logger?.info(
          "serpent-protocol.source-request",
          "Resolving a source asset request.",
          { libraryId, assetId: artifactId },
        );
        // Serpent-485aeb：字体卡片样张页。字体卡片的封面由 Main 的离屏捕获
        // 渲染成 512px 缩略图，因此这里按同一个 source URL + `sample=font`
        // 返回一张生成的 HTML 样张页；页面里的 @font-face 指向去掉该参数的
        // 原始 URL，与页面同源（同 scheme + 同 host），不需要给字体请求放开
        // CORS。样张文字随字体语言切换（`lang`/`family` 由 Worker 解析字体
        // 文件后带上），避免给纯拉丁字体套中文标签渲染成豆腐块。
        if (url.searchParams.get("sample") === "font") {
          const sample = resolveFontSampleRequest(url);
          return new Response(
            createFontSamplePage({
              fontUrl: sample.fontUrl,
              family: sample.family,
              language: sample.language,
            }),
            {
              headers: {
                "cache-control": "no-store",
                "content-type": "text/html; charset=utf-8",
                "x-content-type-options": "nosniff",
              },
            },
          );
        }
        const revisionId = url.searchParams.get("revision");
        if (!revisionId || !/^[A-Za-z0-9_-]{1,255}$/.test(revisionId)) {
          logger?.info(
            "serpent-protocol.invalid-revision",
            "Rejected malformed source revision token.",
          );
          return new Response("Invalid revision", { status: 400 });
        }
        const authorizedSource = resolveModelThumbnailSourceAuthorization({
          libraryId,
          assetId: artifactId,
          revisionId,
        });
        if (authorizedSource) {
          try {
            if (isLibraryMediaReadBlocked(libraryId)) {
              return new Response("Library unavailable", { status: 410 });
            }
            return await createArtifactResponse(
              authorizedSource.absolutePath,
              authorizedSource.mimeType,
              {
                rangeHeader: request.headers.get("range"),
                signal: bindLibraryMediaReadSignal(libraryId, request.signal),
                onStreamError: (error) =>
                  logger?.error("serpent-protocol.model-source-stream", error, {
                    libraryId,
                    assetId: artifactId,
                  }),
              },
            );
          } catch (error) {
            logger?.error("serpent-protocol.model-source-read", error, {
              libraryId,
              assetId: artifactId,
            });
            return new Response("Source file missing", { status: 404 });
          }
        }
        const sourceStartedAt = performance.now();
        const sourceKey: SourcePathResolution = {
          libraryId,
          assetId: artifactId,
          revisionId,
          absolutePath: "",
          mimeType: "",
        };
        const sourceCacheHit = sourcePathCache.has(libraryId, artifactId, revisionId);
        let sourceResult: SourcePathResolution;
        try {
          sourceResult = await sourcePathCache.getOrResolve(sourceKey, async () => {
            const result = await sourceWorkerClient.request({
              type: "media.get-source-path",
              libraryId,
              assetId: artifactId,
              revisionId,
            });
            if (!result.ok || result.type !== "media.source-path") {
              throw new Error("Source not found");
            }
            return {
              libraryId,
              assetId: artifactId,
              revisionId,
              absolutePath: result.absolutePath,
              mimeType: result.mimeType,
            };
          });
        } catch (error) {
          sourcePathCache.delete(libraryId, artifactId, revisionId);
          logger?.info(
            "serpent-protocol.source-stale",
            "Rejected missing or stale source token.",
            { libraryId, assetId: artifactId },
          );
          if (VIEWER_TIMING_LOG) {
            logger?.info("viewer.source-timing", "Source lookup failed.", {
              libraryId,
              assetId: artifactId,
              revisionId,
              cacheHit: sourceCacheHit,
              workerMs: Math.round(performance.now() - sourceStartedAt),
              error: error instanceof Error ? error.message : String(error),
            });
          }
          return new Response("Source not found", { status: 404 });
        }
        if (isLibraryMediaReadBlocked(libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        try {
          const response = await createArtifactResponse(
            sourceResult.absolutePath,
            sourceResult.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(libraryId, request.signal),
              onStreamError: (error) =>
                logger?.error("serpent-protocol.source-stream", error, {
                  libraryId,
                  assetId: artifactId,
                }),
            },
          );
          if (VIEWER_TIMING_LOG) {
            logger?.info("viewer.source-timing", "Source response ready.", {
              libraryId,
              assetId: artifactId,
              revisionId,
              cacheHit: sourceCacheHit,
              workerMs: Math.round(performance.now() - sourceStartedAt),
              status: response.status,
              range: request.headers.get("range") ?? undefined,
            });
          }
          return response;
        } catch (error) {
          sourcePathCache.delete(libraryId, artifactId, revisionId);
          logger?.error("serpent-protocol.source-read", error, {
            libraryId,
            assetId: artifactId,
          });
          return new Response("Source file missing", { status: 404 });
        }
      }

      const absoluteArtifactPath = await resolveArtifactPathBatched(
        libraryId,
        artifactId,
        url.hostname,
      );
      const ext = path.extname(absoluteArtifactPath).toLowerCase();
      const mimeType = artifactProtocolMimeForExtension(ext);

      if (isLibraryMediaReadBlocked(libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }

      // Serpent-1e3d4f: image previews are mirrored into userData on first
      // serve; later sessions stream from the local mirror instead of the
      // (possibly remote) origin. Video proxies/posters stay uncached — they
      // are large and Range-streamed.
      const isCacheableImageMime = mimeType.startsWith("image/");
      const cachedMirror = isCacheableImageMime
        ? previewCache?.locateSync(libraryId, artifactId, ext)
        : null;
      if (cachedMirror) {
        try {
          return await createArtifactResponse(
            cachedMirror,
            mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(libraryId, request.signal),
              onStreamError: (error) =>
                logger?.error("preview-cache.stream", error, {
                  libraryId,
                  artifactId,
                }),
            },
          );
        } catch {
          // Mirror unreadable (evicted mid-stream, permissions): fall through
          // to the origin and let store() refresh the mirror.
        }
      }

      try {
        const response = await createArtifactResponse(
          absoluteArtifactPath,
          mimeType,
          {
            rangeHeader: request.headers.get("range"),
            signal: bindLibraryMediaReadSignal(libraryId, request.signal),
            onStreamError: (error) =>
              logger?.error("serpent-protocol.stream", error, {
                libraryId,
                artifactId,
              }),
          },
        );
        if (isCacheableImageMime && !request.headers.get("range")) {
          void previewCache?.store(libraryId, artifactId, absoluteArtifactPath, ext);
        }
        return response;
      } catch (error) {
        logger?.error("serpent-protocol.read", error, {
          libraryId,
          artifactId,
        });
        // A watcher/library-change event may have invalidated the path after
        // the batch returned. Do not keep serving a stale artifact location
        // after the first failed read; the next request will ask the Worker
        // for the current path.
        artifactPathCache.invalidateArtifact(libraryId, artifactId, url.hostname);
        return new Response("Artifact file missing", { status: 404 });
      }
    } catch (error) {
      logger?.error("serpent-protocol", error, { url: request.url });
      return new Response("Internal error", { status: 500 });
    }
  });

  protocol.handle("serpent-plugin", async (request) => {
    const libraryMedia = parsePluginLibraryMediaRequest(request.url);
    if (libraryMedia !== undefined) {
      if (!pluginActivationCoordinator?.authorizePluginUiLibraryMedia(libraryMedia)) {
        logger?.info("plugin-ui.library-media-rejected", "Rejected unauthorized plugin library media request.", {
          pluginId: libraryMedia.pluginId,
          instanceId: libraryMedia.instanceId,
          contributionId: libraryMedia.contributionId,
          kind: libraryMedia.kind,
        });
        return new Response("Library media access denied", { status: 403 });
      }
      if (isLibraryMediaReadBlocked(libraryMedia.libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }
      if (!workerClient) {
        return new Response("Worker unavailable", { status: 503 });
      }
      try {
        let absolutePath: string | undefined;
        let mimeType: string | undefined;
        if (libraryMedia.kind === "thumbnail") {
          const thumbResult = await workerClient.request({
            type: "media.get-thumbnail-artifact",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
          });
          if (thumbResult.ok && thumbResult.type === "media.thumbnail-artifact") {
            absolutePath = await resolveArtifactPathBatched(
              libraryMedia.libraryId,
              thumbResult.artifactId,
              "preview",
            );
            mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
          } else {
            const previewFallback = await workerClient.request({
              type: "media.get-preview-artifact",
              libraryId: libraryMedia.libraryId,
              assetId: libraryMedia.assetId,
              intent: "viewer",
            });
            if (
              previewFallback.ok
              && previewFallback.type === "media.preview-artifact"
              && previewFallback.status === "ready"
              && previewFallback.playbackMode !== "source"
              && previewFallback.artifactId
            ) {
              absolutePath = await resolveArtifactPathBatched(
                libraryMedia.libraryId,
                previewFallback.artifactId,
                previewFallback.playbackMode === "proxy" ? "proxy" : "preview",
              );
              mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
            }
          }
        } else if (libraryMedia.kind === "preview") {
          const previewResult = await workerClient.request({
            type: "media.get-preview-artifact",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
            intent: "viewer",
          });
          if (previewResult.ok && previewResult.type === "media.preview-artifact" && previewResult.status === "ready") {
            if (previewResult.playbackMode !== "source" && previewResult.artifactId) {
              absolutePath = await resolveArtifactPathBatched(
                libraryMedia.libraryId,
                previewResult.artifactId,
                previewResult.playbackMode === "proxy" ? "proxy" : "preview",
              );
              mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
            }
          }
        }
        if (absolutePath === undefined) {
          const sourceResult = await workerClient.request({
            type: "media.get-asset-path",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
          });
          if (!sourceResult.ok || sourceResult.type !== "media.asset-path") {
            return new Response("Library media not found", { status: 404 });
          }
          absolutePath = sourceResult.absolutePath;
          mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
        }
        if (isLibraryMediaReadBlocked(libraryMedia.libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        const mediaResponse = await createArtifactResponse(
          absolutePath,
          mimeType ?? "application/octet-stream",
          {
            rangeHeader: request.headers.get("range"),
            signal: bindLibraryMediaReadSignal(libraryMedia.libraryId, request.signal),
            onStreamError: (error) =>
              logger?.error("plugin-ui.library-media-stream", error, {
                pluginId: libraryMedia.pluginId,
                libraryId: libraryMedia.libraryId,
                assetId: libraryMedia.assetId,
              }),
          },
        );
        const corsHeaders = new Headers(mediaResponse.headers);
        corsHeaders.set("access-control-allow-origin", "*");
        return new Response(mediaResponse.body, {
          status: mediaResponse.status,
          statusText: mediaResponse.statusText,
          headers: corsHeaders,
        });
      } catch (error) {
        logger?.error("plugin-ui.library-media-read", error, {
          pluginId: libraryMedia.pluginId,
          libraryId: libraryMedia.libraryId,
          assetId: libraryMedia.assetId,
        });
        return new Response("Library media unavailable", { status: 404 });
      }
    }

    const parsed = parsePluginUiAssetRequestFromNavigation(
      request.url,
      request.headers.get("referer") ?? request.headers.get("Referer"),
    );
    if (parsed === undefined) {
      return new Response("Invalid plugin UI URL", { status: 400 });
    }
    const resolved = pluginActivationCoordinator?.resolvePluginUiAsset(parsed);
    if (resolved === undefined) {
      logger?.info("plugin-ui.protocol-rejected", "Rejected an inactive or unallowlisted plugin UI asset.", {
        pluginId: parsed.pluginId,
        instanceId: parsed.instanceId,
        contributionId: parsed.contributionId,
      });
      return new Response("Plugin UI asset not found", { status: 404 });
    }
    try {
      let body: Buffer = await readFile(resolved.absolutePath);
      const contentType = pluginUiMimeType(parsed.relativePath);
      if (contentType.startsWith("text/html")) {
        body = Buffer.from(
          rewritePluginUiHtmlAssetUrls(body.toString("utf8"), request.url),
          "utf8",
        );
      }
      const pluginOrigin = `serpent-plugin://${parsed.pluginId}`;
      return new Response(new Uint8Array(body), {
        headers: {
          "cache-control": "no-store",
          "content-security-policy": [
            "default-src 'none'",
            `script-src 'self' ${pluginOrigin}`,
            `style-src 'self' ${pluginOrigin} 'unsafe-inline'`,
            `img-src 'self' ${pluginOrigin} data: blob:`,
            `font-src 'self' ${pluginOrigin}`,
            `media-src 'self' ${pluginOrigin} data: blob:`,
            `connect-src 'self' ${pluginOrigin} blob:`,
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-src 'none'",
          ].join("; "),
          "content-type": contentType,
          "x-content-type-options": "nosniff",
        },
      });
    } catch (error) {
      logger?.error("plugin-ui.protocol-read", error, {
        pluginId: parsed.pluginId,
        contributionId: parsed.contributionId,
        relativePath: parsed.relativePath,
      });
      return new Response("Plugin UI asset unavailable", { status: 404 });
    }
  });

  // 主进程事件循环滞后监控（SERPENT_LAG_LOG=1）：Main 也是单线程。若 Main 被
  // 同步工作堵住，Renderer 的 IPC 会迟迟不返回，表现就是「切换资源库卡住」，
  // 而 Worker 日志里看不到任何异常。
  if (process.env.SERPENT_LAG_LOG === "1") {
    let lagWindowStart = Date.now();
    const lagTimer = setInterval(() => {
      const now = Date.now();
      const driftMs = now - lagWindowStart - 1_000;
      lagWindowStart = now;
      if (driftMs >= 200) {
        logger?.info("main.eventLoop.lag", "Main event loop was blocked.", { driftMs });
      }
    }, 1_000);
    lagTimer.unref?.();
  }
  ipcMain.handle(LIBRARY_REQUEST_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return {
        ok: false,
        error: createPublicError("INTERNAL_ERROR"),
      } satisfies RendererResult;
    }
    return handleLibraryRequest(input, {
      consumerId: performanceConsumerIdForWindow(event.sender.id),
    });
  });

  ipcMain.on(ASSET_NATIVE_DRAG_CHANNEL, (event, input: unknown) => {
    const dragWindow = mainWindow;
    if (
      !dragWindow ||
      dragWindow.isDestroyed() ||
      event.sender !== dragWindow.webContents
    ) {
      return;
    }
    try {
      const request = parseNativeAssetDragRequest(input);
      startNativeAssetDrag({
        cache: nativeAssetDragCache,
        libraryId: request.libraryId,
        assetIds: request.assetIds,
        imageFactory: nativeImage,
        fallbackIcon: appIconImage,
        startDrag: ({ file, files, icon }) => {
          dragWindow.webContents.startDrag({
            file,
            files: [...files],
            icon: icon as NativeImage,
          });
        },
      });
    } catch (error) {
      logger?.info(
        "main.native-asset-drag",
        "Native asset drag was not started.",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  });

  ipcMain.on(ASSET_NATIVE_DRAG_PRIME_CHANNEL, (event, input: unknown) => {
    if (
      !mainWindow ||
      mainWindow.isDestroyed() ||
      event.sender !== mainWindow.webContents
    ) {
      return;
    }
    try {
      const request = parseNativeAssetDragRequest(input);
      void nativeAssetDragPrimer.primeImmediately(
        request.libraryId,
        request.assetIds,
        "upsert",
      );
    } catch (error) {
      logger?.info(
        "main.native-asset-drag",
        "Native asset drag was not primed.",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  });

  registerAutomationScriptIpc({
    ipcMain,
    isAuthorizedSender: (sender) => Boolean(mainWindow && sender === mainWindow.webContents),
    workerClient: () => workerClient,
    journal: () => automationExecutionJournal,
    gateway: () => automationCommandGateway,
    runtime: () => scriptRuntimeSupervisor,
    scriptFiles: () => automationScriptFiles,
    confirmDesktopWrite: confirmDesktopAutomationWrite,
    logger: () => logger,
    getDesktopState: () => desktopUserStateStore.get(),
    undoGroup: () => ({
      recover: async ({ libraryId, items }) => {
        let undoneCount = 0;
        let skippedCount = 0;
        for (const item of [...items].reverse()) {
          if (!item.reversible) throw new Error('This automation undo item is not reversible.');
          const result = item.kind === 'asset.move'
            ? await activeWorkerClient.request({
              type: 'asset.move-undo',
              libraryId,
              operationId: item.reference,
              conflictStrategy: 'error',
            })
            : item.kind === 'asset.trash'
              ? await activeWorkerClient.request({
                type: 'asset.trash-undo',
                libraryId,
                operationId: item.reference,
              })
              : undefined;
          if (!result) throw new Error(`Automation undo is not supported for ${item.kind}.`);
          if (!result.ok) throw new Error('Automation undo failed.');
          if (result.type === 'asset.move-undone') {
            undoneCount += result.undoneCount;
            skippedCount += result.skippedCount;
          } else if (result.type === 'asset.trash-undone') {
            undoneCount += result.restoredCount;
            skippedCount += result.skippedCount;
          } else {
            throw new Error('Automation undo returned an unexpected result.');
          }
        }
        return { undoneCount, skippedCount };
      },
    }),
  });

  const pluginPackageRequest = pluginPackageManager === undefined
    ? undefined
    : createPluginPackageRequestHandler({
      manager: pluginPackageManager,
      communityCatalog: ensurePluginCommunityCatalogStore(),
      fetchImpl: ensureNetworkService().fetch,
      activationCoordinator: pluginActivationCoordinator,
      settingsStore: pluginSettingsStore,
      storageStore: pluginStorageStore,
      mcpExposureStore: pluginMcpExposureStore,
      crashAttributionStore: pluginCrashAttributionStore,
      currentSessionId: pluginCrashAttributionSessionId,
      searchProviders: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin search providers are unavailable.');
        }
        return pluginProviderScheduler.searchAssets(input);
      },
      mediaProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin media providers are unavailable.');
        }
        return pluginProviderScheduler.resolveMediaProvider(input);
      },
      metadataProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin metadata providers are unavailable.');
        }
        return pluginProviderScheduler.resolveMetadataProvider(input);
      },
      importProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin import providers are unavailable.');
        }
        return pluginProviderScheduler.resolveImportProvider(input);
      },
      exportProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin export providers are unavailable.');
        }
        return pluginProviderScheduler.resolveExportProvider(input);
      },
      aiProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin AI providers are unavailable.');
        }
        return pluginProviderScheduler.resolveAiProvider(input);
      },
      pluginAssetData: async (input) => {
        const client = workerClient;
        if (client === undefined) {
          return { ok: false, failureCode: 'WORKER_UNAVAILABLE', message: 'Library worker is unavailable.' };
        }
        if (input.operation === 'list') {
          const res = await client.request({
            type: 'plugin.asset-data.list',
            libraryId: input.libraryId,
            assetId: input.assetId,
            pluginId: input.pluginId,
          });
          return res.ok && res.type === 'plugin.asset-data.keys'
            ? { ok: true, keys: res.keys }
            : { ok: false, failureCode: 'OPERATION_FAILED' };
        }
        if (input.key === undefined) {
          return { ok: false, failureCode: 'KEY_INVALID' };
        }
        if (input.operation === 'get') {
          const res = await client.request({
            type: 'plugin.asset-data.get',
            libraryId: input.libraryId,
            assetId: input.assetId,
            pluginId: input.pluginId,
            key: input.key,
          });
          return res.ok && res.type === 'plugin.asset-data.value'
            ? { ok: true, value: res.value }
            : { ok: false, failureCode: 'OPERATION_FAILED' };
        }
        if (input.operation === 'delete') {
          const res = await client.request({
            type: 'plugin.asset-data.delete',
            libraryId: input.libraryId,
            assetId: input.assetId,
            pluginId: input.pluginId,
            key: input.key,
          });
          return res.ok && res.type === 'plugin.asset-data.deleted'
            ? { ok: true, deleted: res.deleted }
            : { ok: false, failureCode: 'OPERATION_FAILED' };
        }
        const res = await client.request({
          type: 'plugin.asset-data.set',
          libraryId: input.libraryId,
          assetId: input.assetId,
          pluginId: input.pluginId,
          key: input.key,
          value: input.value,
        });
        return res.ok && res.type === 'plugin.asset-data.written'
          ? { ok: true }
          : { ok: false, failureCode: 'OPERATION_FAILED' };
      },
      resolveLibraryDirectory: async (libraryId) => {
        const client = workerClient;
        if (client === undefined) return undefined;
        const result = await client.request({ type: 'library.list' });
        if (!result.ok || result.type !== 'library.list') return undefined;
        return result.libraries.find((library) => library.libraryId === libraryId)?.libraryPath;
      },
      chooseLocalPackage: selectPluginPackageForInstall,
      notifyInstallProgress: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(PLUGIN_INSTALL_PROGRESS_CHANNEL, event);
        }
      },
      revealPackageDirectory: (absoluteDirectory) => {
        shell.showItemInFolder(absoluteDirectory);
      },
      afterMutation: async ({ requestType, libraryId, libraryDirectory }) => {
        const coordinator = pluginActivationCoordinator;
        if (coordinator === undefined) return;
        try {
          if (requestType === 'plugin-manager.resolve'
            || requestType === 'plugin-manager.safe-mode'
            || requestType === 'plugin-manager.install-local'
            || requestType === 'plugin-manager.install-github'
            || requestType === 'plugin-manager.install-community'
            || requestType === 'plugin-manager.uninstall'
            || requestType === 'plugin-manager.trust'
            || requestType === 'plugin-manager.reload') {
            // Enable/disable (especially user-scoped) and package lifecycle can
            // change contributions in every open library Host.
            await coordinator.refreshOpenLibraries();
          } else if (libraryId !== undefined && libraryDirectory !== undefined) {
            await coordinator.refreshLibrary({ libraryId, libraryDirectory });
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL, {
              libraryId: libraryId ?? null,
              requestType,
            });
          }
          embeddedMcpServer?.notifyToolsChanged();
        } catch (error) {
          logger?.error('plugin.activation.after-mutation', error, { requestType, libraryId });
        }
      },
      logger,
    });
  ipcMain.handle(PLUGIN_MANAGER_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || pluginPackageRequest === undefined) {
      logger?.info('plugin.ipc', 'Rejected plugin manager request.', {
        reason: pluginPackageRequest === undefined ? 'unavailable' : 'unauthorized-sender',
      });
      return { ok: false, code: 'operation-failed' };
    }
    return pluginPackageRequest(input);
  });

  ipcMain.handle(STARTUP_PREFERENCES_GET_CHANNEL, (event): StartupPreferencesSnapshot => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return readStartupPreferencesSnapshot();
    }
    return readStartupPreferencesSnapshot();
  });

  ipcMain.handle(SHORTCUT_BINDINGS_GET_CHANNEL, (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return readShortcutBindingsSnapshot();
    }
    return readShortcutBindingsSnapshot();
  });

  ipcMain.handle(
    SHORTCUT_BINDINGS_EXPORT_CHANNEL,
    async (event): Promise<ShortcutFileExportResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        return { ok: false, error: "unauthorized-sender" };
      }
      return exportShortcutBindingsFile();
    },
  );

  ipcMain.handle(
    SHORTCUT_BINDINGS_IMPORT_CHANNEL,
    async (event): Promise<ShortcutFileImportResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        return { ok: false, error: "unauthorized-sender" };
      }
      return importShortcutBindingsFile();
    },
  );

  ipcMain.handle(
    SHORTCUT_BINDINGS_SET_CHANNEL,
    (event, input: unknown): ShortcutBindingsSetResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.shortcuts", "Rejected shortcut update.", {
          code: "unauthorized-sender",
        });
        return {
          ok: false,
          bindings: readShortcutBindingsSnapshot(),
          error: "unauthorized-sender",
        };
      }
      try {
        return storeShortcutBindings(input);
      } catch (error) {
        logger?.error("shortcuts.store", error);
        return {
          ok: false,
          bindings: readShortcutBindingsSnapshot(),
          error: "shortcut-save-failed",
        };
      }
    },
  );

  ipcMain.handle(STARTUP_PREFERENCES_SET_CHANNEL, (event, input: unknown): StartupPreferencesSnapshot => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info("ipc.startup-preferences", "Rejected startup preference update.", {
        code: "unauthorized-sender",
      });
      return readStartupPreferencesSnapshot();
    }
    try {
      return storeStartupPreferences(input);
    } catch (error) {
      logger?.error("startup.login-item", error);
      return {
        ...readStartupPreferencesSnapshot(),
        registrationFailed: true,
      };
    }
  });

  ipcMain.handle(NETWORK_SETTINGS_GET_CHANNEL, (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return DEFAULT_NETWORK_SETTINGS_SNAPSHOT;
    }
    return ensureNetworkService().getSnapshot();
  });

  ipcMain.handle(NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL, (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return null;
    }
    let bookmark: { title?: string; url?: string } | null;
    try {
      bookmark = clipboard.readBookmark?.() ?? null;
    } catch {
      bookmark = null;
    }
    return extractOnlineLinkFromClipboard(clipboard.readText(), clipboard.readHTML(), bookmark);
  });

  ipcMain.handle(NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL, async (event, rawUrl: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return null;
    }
    if (typeof rawUrl !== 'string') return null;
    const valid = validateOnlineHttpUrl(rawUrl);
    if (!valid) return null;
    const resolved = await ensureOnlineMediaService().resolveUrl({ url: valid });
    if (!resolved.ok) return null;
    return {
      url: resolved.url,
      ...(resolved.title ? { title: resolved.title } : {}),
      kind: resolved.kind,
    };
  });

  ipcMain.handle(NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL, async (event, rawEmbedUrl: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return null;
    }
    if (typeof rawEmbedUrl !== 'string') return null;
    onlineEmbedHost ??= new OnlineEmbedHostServer();
    try {
      return await onlineEmbedHost.resolveFrameUrl(rawEmbedUrl);
    } catch (error) {
      logger?.error('online-embed-host.resolve', error);
      return null;
    }
  });

  ipcMain.handle(NETWORK_SETTINGS_SAVE_PROXY_CHANNEL, async (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const parsed = saveNetworkProxyInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        code: "invalid-proxy-host",
        snapshot: ensureNetworkService().getSnapshot(),
      } as const;
    }
    return ensureNetworkService().saveProxy(parsed.data);
  });

  ipcMain.handle(NETWORK_SETTINGS_TEST_PROXY_CHANNEL, async (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const parsed = testNetworkProxyInputSchema.safeParse(input ?? {});
    if (!parsed.success) {
      return { ok: false, code: "invalid-test-url" } as const;
    }
    return ensureNetworkService().testProxyConnection(parsed.data);
  });

  ipcMain.handle(NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const allow = Boolean(
      typeof input === "object" && input !== null && "allowAnyWebpage" in input
        ? (input as { allowAnyWebpage?: unknown }).allowAnyWebpage
        : false,
    );
    return ensureNetworkService().setAllowAnyWebpage(allow);
  });

  ipcMain.handle(NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const domain =
      typeof input === "object" && input !== null && "domain" in input && typeof (input as { domain?: unknown }).domain === "string"
        ? (input as { domain: string }).domain
        : "";
    return ensureNetworkService().addTrustedDomain(domain);
  });

  ipcMain.handle(NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const domain =
      typeof input === "object" && input !== null && "domain" in input && typeof (input as { domain?: unknown }).domain === "string"
        ? (input as { domain: string }).domain
        : "";
    return ensureNetworkService().removeTrustedDomain(domain);
  });

  ipcMain.handle(
    APP_UPDATE_CHECK_CHANNEL,
    async (event): Promise<AppUpdateCheckResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info('ipc.app-update', 'Rejected update check request.', {
          code: 'unauthorized-sender',
        });
        return { ok: false, status: 'error', code: 'unauthorized-sender' };
      }
      if (appUpdateService === undefined) {
        return { ok: false, status: 'error', code: 'service-unavailable' };
      }
      return appUpdateService.checkForUpdates();
    },
  );

  ipcMain.handle(
    APP_UPDATE_INSTALL_CHANNEL,
    async (event): Promise<AppUpdateInstallResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info('ipc.app-update', 'Rejected update install request.', {
          code: 'unauthorized-sender',
        });
        return { ok: false, status: 'error', code: 'unauthorized-sender' };
      }
      if (appUpdateService === undefined) {
        return { ok: false, status: 'error', code: 'service-unavailable' };
      }
      const result = await appUpdateService.downloadAndInstall();
      if (result.ok && result.action === 'installer-opened') {
        beginUpdateHandoff();
        setImmediate(() => {
          app.quit();
        });
      }
      return result;
    },
  );

  ipcMain.on(APP_UPDATE_CANCEL_CHANNEL, (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info('ipc.app-update', 'Rejected update cancel request.', {
        code: 'unauthorized-sender',
      });
      return;
    }
    appUpdateService?.cancelDownload();
  });

  // 渲染进程请求在系统浏览器打开外部链接（检查器「源链接」跳转）。
  // 发送者与 URL 双重校验，仅放行不含凭据的 HTTP(S)。失败回传公开错误码；日志不含 URL。
  ipcMain.handle(
    OPEN_EXTERNAL_URL_CHANNEL,
    async (event, input: unknown): Promise<OpenExternalUrlResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.open-external-url", "Rejected open-external-url request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const resolved = resolveOpenExternalUrlTarget(input);
      if (!resolved.ok) {
        logger?.info("ipc.open-external-url", "Rejected open-external-url request.", {
          code: resolved.code,
        });
        return resolved;
      }
      try {
        await shell.openExternal(resolved.url);
        return { ok: true };
      } catch (error) {
        logger?.error("ipc.open-external-url", error, { code: "shell_failure" });
        return { ok: false, code: "shell_failure" };
      }
    },
  );

  ipcMain.handle(
    CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL,
    (event, input: unknown): boolean => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return false;
      const dataUrl =
        typeof input === "object" && input !== null && "dataUrl" in input
          ? (input as { dataUrl?: unknown }).dataUrl
          : undefined;
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) return false;
      try {
        const img = nativeImage.createFromDataURL(dataUrl);
        if (img.isEmpty()) return false;
        clipboard.writeImage(img);
        return true;
      } catch {
        return false;
      }
    },
  );

  ipcMain.handle(
    CLIPBOARD_WRITE_TEXT_CHANNEL,
    (event, input: unknown): boolean => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return false;
      const text =
        typeof input === "object" && input !== null && "text" in input
          ? (input as { text?: unknown }).text
          : undefined;
      if (typeof text !== "string" || text.length > 65_536) return false;
      try {
        clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  );

  // Reveal serpent.log in the file manager without exposing the path to Renderer.
  ipcMain.handle(
    REVEAL_APP_LOG_CHANNEL,
    (event): RevealAppLogResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.reveal-app-log", "Rejected reveal-app-log request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      if (!appLogPath || !existsSync(appLogPath)) {
        logger?.info("ipc.reveal-app-log", "App log file missing.", {
          code: "log_missing",
        });
        return { ok: false, code: "log_missing" };
      }
      try {
        shell.showItemInFolder(appLogPath);
        return { ok: true };
      } catch (error) {
        logger?.error("ipc.reveal-app-log", error, { code: "shell_failure" });
        return { ok: false, code: "shell_failure" };
      }
    },
  );

  // Read only the recent, already-redacted entries for the in-app diagnostics view.
  // The absolute log path remains Main-owned and never crosses the bridge.
  ipcMain.handle(
    READ_APP_LOG_CHANNEL,
    (event, input: unknown): ReadAppLogResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.read-app-log", "Rejected read-app-log request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const request = parseReadAppLogRequest(input);
      if (!request) {
        logger?.info("ipc.read-app-log", "Rejected malformed app-log filter.", {
          code: "malformed_request",
        });
        return { ok: false, code: "malformed_request" };
      }
      if (!appLogPath || !existsSync(appLogPath)) {
        logger?.info("ipc.read-app-log", "App log file missing.", {
          code: "log_missing",
        });
        return { ok: false, code: "log_missing" };
      }
      try {
        return {
          ok: true,
          entries: logger?.readRecent(500, {
            redactPaths: true,
            automationCorrelationId: request.automationCorrelationId,
          }) ?? [],
          fileName: path.basename(appLogPath),
        };
      } catch (error) {
        logger?.error("ipc.read-app-log", error, { code: "read_failure" });
        return { ok: false, code: "read_failure" };
      }
    },
  );

  // 文本输入右键：仅授权主窗口弹出 role 编辑菜单；Renderer 只传坐标。
  ipcMain.handle(
    SHOW_EDIT_CONTEXT_MENU_CHANNEL,
    (event, input: unknown): ShowEditContextMenuResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.show-edit-context-menu", "Rejected edit context menu.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const result = popupEditContextMenu(event.sender, input);
      if (!result.ok) {
        logger?.info("ipc.show-edit-context-menu", "Rejected edit context menu.", {
          code: result.code,
        });
      }
      return result;
    },
  );

  // Serpent-166q: text-field ⌘C fallback when Edit menu routes through renderer.
  ipcMain.handle(NATIVE_EDIT_COPY_CHANNEL, (event): void => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    event.sender.copy();
  });
  ipcMain.handle(NATIVE_EDIT_COMMAND_CHANNEL, (event, input: unknown): void => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    if (input === "paste") event.sender.paste();
    if (input === "select-all") event.sender.selectAll();
    if (input === "cut") event.sender.cut();
  });

  // Bootstrap dialog locale from OS before Renderer syncs (Serpent-bwb).
  appLocale = mapSystemLocaleToAppLocale(app.getLocale());

  ipcMain.on(APP_LOCALE_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info("ipc.app-locale", "Rejected app-locale update.", {
        code: "unauthorized_sender",
      });
      return;
    }
    const parsed = tryParseAppLocaleSync(input);
    if (!parsed.ok) {
      logger?.info("ipc.app-locale", "Dropped malformed app-locale update.", {
        code: parsed.code,
        issuePaths: parsed.issuePaths,
      });
      return;
    }
    appLocale = parsed.locale;
    installCurrentApplicationMenu();
    windowsTray?.updateLocale(appLocale);
  });

  // Serpent-q0b1: the renderer syncs native menu item enabled-state (business
  // undo/redo availability). Only commands from the real window are accepted.
  ipcMain.handle(LINKED_MISSING_VISIBILITY_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    if (typeof input !== "boolean") return;
    showMissingLinkedFiles = input;
    workerClient?.publishShowMissingLinkedFiles(input);
    setApplicationMenuCommandChecked("library.show-missing-linked", input);
  });

  ipcMain.handle(APPLICATION_MENU_ITEM_STATE_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return;
    }
    const record = input as { command?: unknown; enabled?: unknown; label?: unknown } | null;
    if (record === null || typeof record !== "object") return;
    if (typeof record.command !== "string") return;
    if (typeof record.enabled === "boolean") {
      setApplicationMenuCommandEnabled(record.command, record.enabled);
    }
    if (typeof record.label === "string" && record.label.length > 0 && record.label.length <= 200) {
      setApplicationMenuCommandLabel(record.command, record.label);
    }
  });

  ipcMain.on(ACTIVE_CONTEXT_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info("ipc.active-context", "Rejected active-context update.", {
        code: "unauthorized_sender",
      });
      return;
    }
    const parsed = tryParseActiveContext(input);
    if (!parsed.ok) {
      logger?.info("ipc.active-context", "Dropped malformed active-context update.", {
        code: parsed.code,
        issuePaths: parsed.issuePaths,
      });
      return;
    }
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
    if (windowId !== undefined) {
      focusedContexts.set(windowId, parsed.context);
      if (parsed.context.libraryId) {
        lastExtensionTargetWindowId = windowId;
      }
      if (
        extensionBrowseFoldersStorePath &&
        parsed.context.libraryId &&
        parsed.context.selectedFolderId
      ) {
        recordExtensionBrowseFolder(
          extensionBrowseFoldersStorePath,
          parsed.context.libraryId,
          parsed.context.selectedFolderId,
        );
      }
    }
  });

  ipcMain.on(BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL, (_event, input: unknown) => {
    const enabled =
      typeof input === "object" &&
      input !== null &&
      "enabled" in input &&
      Boolean((input as { enabled?: unknown }).enabled);
    setWindowsBrowseShortcutAcceleratorsEnabled(enabled);
  });

  ipcMain.on(APPLICATION_SHORTCUTS_ENABLED_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const enabled =
      typeof input === "object" &&
      input !== null &&
      "enabled" in input &&
      Boolean((input as { enabled?: unknown }).enabled);
    setWindowsApplicationShortcutAcceleratorsEnabled(enabled);
  });

  ipcMain.on(DESKTOP_STATE_SYNC_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    desktopUserStateStore.setFromRenderer(input);
  });

  ipcMain.on(VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const active =
      typeof input === "object" &&
      input !== null &&
      "active" in input &&
      (input as { active?: unknown }).active === true;
    if (active) viewerEscapeActiveContents.add(event.sender.id);
    else viewerEscapeActiveContents.delete(event.sender.id);
  });

  ipcMain.on(VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL, (event, input: unknown) => {
    const scope = typeof input === "object" && input !== null && "scope" in input
      && (input as { scope?: unknown }).scope === "viewer.audio"
      ? "viewer.audio"
      : "viewer.video";
    const active =
      typeof input === "object" &&
      input !== null &&
      "active" in input &&
      Boolean((input as { active?: unknown }).active);
    setViewerVideoShortcutCaptureActive(
      event.sender,
      active,
      readShortcutBindingsSnapshot(),
      scope,
    );
  });

  ipcMain.on(PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL, (event, payload: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info('ipc.plugin-input-capture', 'Rejected input capture event.', {
        code: 'unauthorized_sender',
      });
      return;
    }
    const parsed = parsePluginInputCapturePublishPayload(payload);
    if (parsed === null) return;
    const result = pluginInputCaptureBroker?.publish(parsed);
    if (result === 'queued') schedulePluginInputCaptureFlush();
    if (result === 'released') publishPluginInputCaptureSessionsToRenderer();
  });

  ipcMain.on(PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL, (event, payload: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info('ipc.plugin-input-capture', 'Rejected system modal seam.', {
        code: 'unauthorized_sender',
      });
      return;
    }
    const parsed = parsePluginInputCaptureSystemModalPayload(payload);
    if (parsed === null) return;
    pluginInputCaptureBroker?.setSystemModalActive(parsed.active);
  });

  // Install before the first window so macOS does not keep Electron's default
  // View→Zoom accelerators that steal Cmd+=/-/0 (Serpent-46i9).
  // Windows: hides menu bar for frameless shell (Serpent-znex).
  installCurrentApplicationMenu();

  registerWindowControls({
    getMainWindow: () => mainWindow,
    logger,
  });

  const startupPreferences = readStartupPreferences(startupPreferencesPath());
  if (startupPreferences.openAtLogin) {
    try {
      applyStartupLoginItem({
        platform: process.platform,
        packaged: app.isPackaged,
        e2e: process.env.SERPENT_E2E === "1",
        preferences: startupPreferences,
        setLoginItemSettings: (settings) => {
          app.setLoginItemSettings({
            openAtLogin: settings.openAtLogin,
            ...(settings.args === undefined ? {} : { args: [...settings.args] }),
            ...(settings.enabled === undefined ? {} : { enabled: settings.enabled }),
          });
        },
      });
    } catch (error) {
      logger?.error("startup.login-item", error);
    }
  }

  await createMainWindow();
  try {
    await embeddedMcpServer?.initialize();
  } catch (error) {
    logger?.error('mcp.server.initialize', error);
  }
  windowsTray = createWindowsTray({
    getMainWindow: () => mainWindow,
    onQuit: () => app.quit(),
    locale: appLocale,
  });

  extensionBrowseFoldersStorePath = path.join(
    app.getPath("userData"),
    "extension-recent-browse-folders.json",
  );

  // Start the browser-extension HTTP server on 127.0.0.1.
  try {
      segmentedMediaTransferManager = new SegmentedMediaTransferManager(
        app.getPath("temp"),
        {
          resolveTarget: async (request) => {
            const routing = getExtensionSaveRouting();
            const context = routing.context;
            if (!context) return undefined;
            const targetFolderId = request.targetCollectionId
              ? undefined
              : request.targetFolderId !== undefined
                ? request.targetFolderId ?? undefined
                : context.selectedFolderId;
            return {
              libraryId: context.libraryId,
              ...(targetFolderId === undefined ? {} : { targetFolderId }),
              ...(request.targetCollectionId === undefined
                ? {}
                : { targetCollectionId: request.targetCollectionId }),
              targetWindowId: routing.targetWindowId,
            };
          },
          commit: commitSegmentedMediaTransfer,
          cancelCommit: cancelSegmentedMediaWorkerTransfer,
        },
      );
      await segmentedMediaTransferManager.initialize();
    await reapExtensionUploadStaging(uploadStagingRoot, (error) => {
      logger?.error("extension-server.stale-upload", error);
    });
    extensionServer = await createExtensionServer({
      port: 19876,
      uploadStagingRoot,
      segmentedMediaTransferManager,
      onListFolders: handleListFolders,
      onListCollections: handleListCollections,
      onSaveIntent: handleSaveIntent,
      onSaveOnline: handleSaveOnlineIntent,
      onSaveUpload: handleSaveUpload,
      onUndoAsset: handleUndoExtensionAsset,
      onMoveAsset: handleMoveExtensionAsset,
      onError: (err) => logger?.error("extension-server", err),
    });
    logger?.info(
      "extension-server",
      `Browser extension server started on port ${extensionServer.port}.`,
    );
  } catch (error) {
    logger?.error("extension-server", error);
    // Extension server failure is non-fatal; the app continues without it.
  }

  initializePreviewCache();

  startupComplete = true;
}

// Serpent-tluf: must run before app ready — the macOS application menu's
// first item always displays the application name, and a ready-late
// setName is too late for it (dev otherwise shows "Electron").
app.setName("Serpent");

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("browser-window-created", (_event, window) => {
    suppressWindowDuringUpdateHandoff(window);
  });

  app.on("second-instance", handleSecondInstance);

  app
    .whenReady()
    .then(startApplication)
    .catch((error: unknown) => {
      logger?.error("main.startup", error);
      dialog.showErrorBox(
        "Serpent could not start",
        toPublicError(error).message,
      );
      app.quit();
    });

  app.on("activate", () => {
    if (!shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return;
    if (!startupComplete) return;
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
    else focusMainWindow();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("will-quit", () => {
    void embeddingTestIndex?.close().catch((error) => {
      logger?.error('embedding.local-index.close', error, { reason: 'application-quit' });
    });
    void embeddingHttpIndex?.close().catch((error) => {
      logger?.error('embedding.http-index.close', error, { reason: 'application-quit' });
    });
    void cleanupAllExternalSources();
    syncAutoScheduler?.stop();
    syncAutoScheduler = undefined;
    windowsTray?.destroy();
    windowsTray = undefined;
  });

  app.on("before-quit", (event) => {
    applicationQuitting = true;
    aiQueueScheduler.clearAll();
    criticalConfirmationWindowManager?.dispose();
    criticalConfirmationWindowManager = undefined;
    criticalConfirmationBroker?.dispose();
    criticalConfirmationBroker = undefined;
    mcpScriptApprovalBroker?.dispose();
    mcpScriptApprovalBroker = undefined;
    if (quitAfterShutdown || (!workerClient && !embeddingTestIndex && !embeddingHttpIndex && !onlineEmbedHost)) return;
    event.preventDefault();
    if (applicationShutdownPromise) return;

    // Slice E: fail in-flight model thumbnail renders and destroy the window.
    offscreenThumbnailRenderer?.dispose();
    offscreenThumbnailRenderer = undefined;

    pluginActivationCoordinator?.dispose('supervisor-shutdown');

    // Close loopback listeners before the worker drain so an update handoff
    // does not keep a port open while the installer starts the next process.
    const mcpClose = releaseLoopbackListeners();
    // Stop model processes before app.exit(), which bypasses will-quit.
    applicationShutdownPromise = (async (): Promise<void> => {
      const results = await Promise.allSettled([
        mcpClose,
        embeddingTestIndex?.close(),
        embeddingHttpIndex?.close(),
        onlineEmbedHost?.close(),
      ]);
      for (const [index, result] of results.entries()) {
        if (result.status !== "rejected") continue;
        const source = ["automation.mcp.close", "embedding.local-index.close", "embedding.http-index.close"][index]
          ?? "application.shutdown.close";
        logger?.error(source, result.reason, { reason: "application-quit" });
      }
      try {
        await workerClient?.shutdown();
      } catch (error) {
        logger?.error("library.worker.shutdown", error, { reason: "application-quit" });
      }
      quitAfterShutdown = true;
      // The first app.quit() is intentionally intercepted above while owned
      // processes and the Worker drain. app.exit() then completes that quit.
      app.exit(0);
    })();
    void applicationShutdownPromise.catch((error: unknown) => {
      logger?.error("application.shutdown", error);
      quitAfterShutdown = true;
      app.exit(0);
    });
  });
}
