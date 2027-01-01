import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  app,
  dialog,
  protocol,
} from "electron";

import { THUMBNAIL_CHANNEL } from "../shared/protocol/channels";
import { toPublicError } from "../shared/protocol/errors";
import { shouldHandleSecondaryLaunch } from "../shared/startup-preferences";
import {
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH,
} from "../shared/window-edge-resize";
import { applyDevAppIcon } from "./app-icon";
import { AppLogger } from "./app-logger";
import { cleanupStaleClipboardImages } from "./desktop-ingestion";
import { createDesktopUserStateStore } from "./desktop-user-state-store";
import { resolveE2eRenderingPolicy } from "./e2e-rendering-policy";
import {
  readActiveLibraryPath,
  recentLibraryAutoOpenEnabled,
} from "./recent-libraries";
import { logRendererChildProcessGone } from "./renderer-diagnostics";
import { bindRendererKeyboardFocusLogger } from "./renderer-keyboard-focus";
import {
  createAppUpdateCoordinator,
  registerNativeDragIpc,
  registerShellAndSettingsIpc,
} from "./runtime/app-update-and-shell-ipc";
import {
  createAutomationAndMcpCoordinator,
  createCriticalConfirmationFacade,
} from "./runtime/automation-and-mcp-coordinator";
import {
  createExtensionServerCoordinator,
  createWorkerEventAndAiCoordinator,
} from "./runtime/extension-and-ai-coordinator";
import { createLibraryRequestPipeline } from "./runtime/library-request-pipeline";
import {
  createMediaArtifactFacade,
  createOnlineNetworkFacade,
} from "./runtime/media-and-online-facade";
import { registerMultiWindowIpc } from "./runtime/multi-window-ipc";
import {
  createAiConfigurationRepository,
  createEmbeddingConfigurationRepository,
  createLibraryPersistenceRepository,
  createPreferencesAndShortcutsRepository,
  createSyncConfigurationRepository,
} from "./runtime/persistence-repositories";
import { createPluginHostCoordinator } from "./runtime/plugin-host-coordinator";
import { registerSerpentProtocols } from "./runtime/protocol-router";
import {
  broadcastToWorkspaceWindows,
  createMainRuntimeContext,
  getVisibleWorkspaceWindows,
  isAuthorizedWindowSender,
} from "./runtime/runtime-context";
import { createMainWindowCoordinator } from "./runtime/window-coordinator";
import { serpentProtocolSchemes } from "./serpent-protocol-privileges";
import { chooseUniqueSessionLogPath, pruneSessionLogs } from "./session-log";
import { registerWindowControls } from "./window-controls";
import { createWindowsTray } from "./windows-tray";
import { LibraryWorkerClient } from "./worker-client";

// ── Pre-Ready Chromium & Process Bootstrap ───────────────────────────────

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

const allowMultiInstance = process.env.SERPENT_ALLOW_MULTI_INSTANCE === "1";
if (allowMultiInstance && process.env.SERPENT_E2E !== "1") {
  app.setPath(
    "userData",
    path.join(app.getPath("userData"), "dev-instances", `pid-${process.pid}`),
  );
}

protocol.registerSchemesAsPrivileged(serpentProtocolSchemes());

if (e2eRenderingPolicy.disableHardwareAcceleration) {
  app.disableHardwareAcceleration();
}

app.enableSandbox();

const hasSingleInstanceLock = allowMultiInstance
  ? true
  : app.requestSingleInstanceLock();

// ── Composition Root Wiring ──────────────────────────────────────────────

const ctx = createMainRuntimeContext({
  mainBundleDirectory: __dirname,
  devServerUrl:
    typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === "string" &&
    MAIN_WINDOW_VITE_DEV_SERVER_URL.length > 0
      ? MAIN_WINDOW_VITE_DEV_SERVER_URL
      : undefined,
  viteRendererName:
    typeof MAIN_WINDOW_VITE_NAME === "string"
      ? MAIN_WINDOW_VITE_NAME
      : "main_window",
});

const desktopUserStateStore = createDesktopUserStateStore();
const onlineNetworkFacade = createOnlineNetworkFacade(ctx);
const mediaFacade = createMediaArtifactFacade(ctx);
const aiRepo = createAiConfigurationRepository(ctx);
const syncRepo = createSyncConfigurationRepository();
const embeddingRepo = createEmbeddingConfigurationRepository(ctx);

const libraryPersistence = createLibraryPersistenceRepository(ctx, {
  onRecentLibrariesMutated: () => {
    windowCoordinator.refreshApplicationMenuRecentLibraries();
  },
});

const preferencesRepo = createPreferencesAndShortcutsRepository(ctx, {
  onShortcutBindingsChanged: (bindings) => {
    windowCoordinator.installCurrentApplicationMenu(bindings);
  },
});

const confirmations = createCriticalConfirmationFacade(ctx);

const workerEventAndAiCoordinator = createWorkerEventAndAiCoordinator(ctx, {
  aiRepo,
  embeddingRepo,
  mediaFacade,
  getPluginActivationCoordinator: () =>
    pluginCoordinator.getActivationCoordinator(),
  pluginThumbnailExtensionsFor: (libraryId) =>
    pluginCoordinator.pluginThumbnailExtensionsFor(libraryId),
  notifyLibraryOpenedSideEffects: async (input) => {
    await pluginCoordinator.notifyLibraryOpenedSideEffects(input);
  },
});

const extensionCoordinator = createExtensionServerCoordinator(ctx, {
  focusSerpentWindow: (windowId) =>
    windowCoordinator.focusSerpentWindow(windowId),
  publishExtensionSaveCompleted:
    workerEventAndAiCoordinator.publishExtensionSaveCompleted,
  enqueueAutoAnalyzeAfterImport:
    workerEventAndAiCoordinator.enqueueAutoAnalyzeAfterImport,
});

const windowCoordinator = createMainWindowCoordinator(ctx, {
  bounds: {
    defaultWidth: 1440,
    defaultHeight: 900,
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
  },
  e2eRenderingPolicy,
  desktopUserStateStore,
  configureOnlineWebSession: onlineNetworkFacade.configureOnlineWebSession,
  readShortcutBindingsSnapshot: preferencesRepo.readShortcutBindingsSnapshot,
  nativeMenuRecentLibraries: libraryPersistence.nativeMenuRecentLibraries,
  getPluginInputCaptureBroker: () =>
    pluginCoordinator.getInputCaptureBroker(),
  publishPluginInputCaptureSessionsToRenderer: () => {
    pluginCoordinator.publishPluginInputCaptureSessionsToRenderer();
  },
  onWindowFocusedForExtension: extensionCoordinator.onWindowFocused,
  onMainWindowClosedForExtension: extensionCoordinator.onWindowClosed,
});

const automationCoordinator = createAutomationAndMcpCoordinator(ctx, {
  confirmations,
  desktopUserStateStore,
  syncRepo,
  getEmbeddingRuntime: () => ({
    readCatalog: embeddingRepo.readEmbeddingModels,
    writeCatalog: embeddingRepo.writeEmbeddingModels,
    readServices: embeddingRepo.readEmbeddingServices,
    writeServices: embeddingRepo.writeEmbeddingServices,
    serviceCredentials: {
      has: embeddingRepo.hasEmbeddingServiceKey,
      read: embeddingRepo.readEmbeddingServiceKey,
      write: embeddingRepo.writeEmbeddingServiceKey,
      delete: embeddingRepo.deleteEmbeddingServiceKey,
    },
    userDataPath: () => app.getPath("userData"),
    homePath: () => app.getPath("home"),
    readBindings: embeddingRepo.readEmbeddingBindings,
    writeBindings: embeddingRepo.writeEmbeddingBindings,
    embeddingIndex: embeddingRepo.embeddingIndex(),
    embeddingHttpIndex: embeddingRepo.embeddingHttp(),
    fetchImpl: onlineNetworkFacade.ensureNetworkService().fetch,
    stopGemmaIndex: () => {
      void embeddingRepo.closeLocalIndex();
    },
    stopHttpIndex: async () => {
      await embeddingRepo.closeHttpIndex();
    },
    logError: (scope, error, context) => {
      ctx.logger?.error(scope, error, context);
    },
  }),
  recentLibraryPath: libraryPersistence.recentLibraryPath,
  rememberOpenedLibrary: libraryPersistence.rememberOpenedLibrary,
  refreshApplicationMenuRecentLibraries:
    windowCoordinator.refreshApplicationMenuRecentLibraries,
  publishLifecycle: workerEventAndAiCoordinator.publishLifecycle,
  processAiQueue: workerEventAndAiCoordinator.processAiQueue,
  enqueueAutoAnalyzeAfterImport:
    workerEventAndAiCoordinator.enqueueAutoAnalyzeAfterImport,
  selectAutomationScriptToOpen: windowCoordinator.selectAutomationScriptToOpen,
  selectAutomationScriptToSave: windowCoordinator.selectAutomationScriptToSave,
  notifyLibraryOpenedSideEffects: async (input) => {
    await pluginCoordinator.notifyLibraryOpenedSideEffects(input);
  },
  getPluginActivationCoordinator: () =>
    pluginCoordinator.getActivationCoordinator(),
  getPluginMcpToolProvider: () => pluginCoordinator.getMcpToolProvider(),
  deliverPluginWidgetEvent: (pluginInstanceId, sessionId, event) => {
    pluginCoordinator.deliverWidgetEvent(pluginInstanceId, sessionId, event);
  },
});

const pluginCoordinator = createPluginHostCoordinator(ctx, {
  aiRepo,
  ensureNetworkService: onlineNetworkFacade.ensureNetworkService,
  processAiQueue: workerEventAndAiCoordinator.processAiQueue,
  selectPluginPackageForInstall: windowCoordinator.selectPluginPackageForInstall,
  getAutomationGateway: automationCoordinator.getGateway,
  getPluginAutomationContexts: () => automationCoordinator.pluginAutomationContexts,
  notifyMcpToolsChanged: automationCoordinator.notifyMcpToolsChanged,
});

const libraryRequestPipeline = createLibraryRequestPipeline(ctx, {
  aiRepo,
  syncRepo,
  embeddingRepo,
  libraryPersistence,
  mediaFacade,
  confirmations,
  ensureNetworkService: onlineNetworkFacade.ensureNetworkService,
  createNativeDialogHost: windowCoordinator.createNativeDialogHost,
  selectDirectory: windowCoordinator.selectDirectory,
  selectImportSources: windowCoordinator.selectImportSources,
  refreshApplicationMenuRecentLibraries:
    windowCoordinator.refreshApplicationMenuRecentLibraries,
  publishLifecycle: workerEventAndAiCoordinator.publishLifecycle,
  processAiQueue: workerEventAndAiCoordinator.processAiQueue,
  cancelAiQueue: workerEventAndAiCoordinator.cancelAiQueue,
  enqueueAutoAnalyzeAfterImport:
    workerEventAndAiCoordinator.enqueueAutoAnalyzeAfterImport,
  notifyLibraryOpenedSideEffects: pluginCoordinator.notifyLibraryOpenedSideEffects,
  getPluginActivationCoordinator: pluginCoordinator.getActivationCoordinator,
  clearPluginAutomationContextsForLibrary:
    automationCoordinator.clearPluginAutomationContextsForLibrary,
});

let loopbackRelease: Promise<void> | undefined;

function releaseLoopbackListeners(): Promise<void> {
  if (loopbackRelease !== undefined) return loopbackRelease;
  const extensionClose = extensionCoordinator.closeExtensionLoopback();
  const mcpClose = automationCoordinator.closeMcpLoopback();
  loopbackRelease = Promise.all([extensionClose, mcpClose])
    .then(() => undefined)
    .catch((error: unknown) => {
      ctx.logger?.error("automation.mcp.close", error);
    });
  return loopbackRelease;
}

const appUpdateCoordinator = createAppUpdateCoordinator(ctx, {
  onlineNetworkFacade,
  releaseLoopbackListeners,
});

// ── Startup & Application Lifecycle Orchestration ────────────────────────

async function startApplication(): Promise<void> {
  if (process.platform === "darwin") {
    app.setAboutPanelOptions({
      applicationName: "Serpent",
      applicationVersion: app.getVersion(),
    });
  }
  if (process.platform === "win32") {
    app.setAppUserModelId("com.serpent.app");
  }
  if (
    process.env.SERPENT_E2E === "1" &&
    process.env.SERPENT_E2E_USER_DATA_PATH
  ) {
    app.setAppLogsPath(
      path.join(process.env.SERPENT_E2E_USER_DATA_PATH, "logs"),
    );
  } else {
    app.setAppLogsPath();
  }

  ctx.appLogPath = chooseUniqueSessionLogPath(app.getPath("logs"), new Date());
  ctx.logger = new AppLogger(ctx.appLogPath);
  bindRendererKeyboardFocusLogger(ctx.logger);
  void libraryPersistence.sweepOrphanExternalLibraryStagingOnStartup();

  await appUpdateCoordinator.initializeAppUpdateService();

  try {
    pruneSessionLogs(app.getPath("logs"));
  } catch (error) {
    ctx.logger?.error("session-log.prune", error);
  }

  confirmations.initializeBrokers();

  app.on("child-process-gone", (_event, details) => {
    logRendererChildProcessGone(ctx.logger, undefined, details);
  });
  applyDevAppIcon();

  const uploadStagingRoot = path.join(
    app.getPath("userData"),
    "extension-uploads",
  );
  const staleClipboardCount = cleanupStaleClipboardImages(app.getPath("temp"));
  if (staleClipboardCount > 0) {
    ctx.logger.info(
      "desktop-ingestion.clipboard-cleanup",
      "Removed stale clipboard staging directories.",
      { removedCount: staleClipboardCount },
    );
  }

  ctx.workerClient = new LibraryWorkerClient(
    path.join(ctx.mainBundleDirectory, "library_worker.js"),
    ctx.logger,
    {
      ...process.env,
      SERPENT_LIBRARY_METADATA_CACHE_PATH: path.join(
        app.getPath("userData"),
        "library-metadata-cache",
      ),
      SERPENT_SEMANTIC_LEGACY_CACHE_ROOT: app.getPath("userData"),
      SERPENT_EXTENSION_STAGING_ROOT: uploadStagingRoot,
      SERPENT_MAIN_PROCESS_SESSION_ID: ctx.mainProcessSessionId,
    },
  );

  const activeNetworkService = onlineNetworkFacade.ensureNetworkService();
  await activeNetworkService.applyCurrentProxyToSessions();
  app.on("login", (event, _webContents, _request, authInfo, callback) => {
    if (activeNetworkService.handleProxyLogin(authInfo, callback)) {
      event.preventDefault();
    }
  });
  const activeOnlineMediaService =
    onlineNetworkFacade.ensureOnlineMediaService();

  await ctx.workerClient.start();
  ctx.workerClient.onNetworkResolveProxyRequest((url) =>
    activeNetworkService.resolveSystemProxyString(url),
  );
  ctx.workerClient.onOnlineMediaResolveRequest((req) =>
    activeOnlineMediaService.resolveUrl(req),
  );
  ctx.workerClient.onOnlineMediaThumbnailRequest((req) =>
    activeOnlineMediaService.captureThumbnail(req),
  );
  ctx.workerClient.onOnlineMediaDownloadVideoRequest((req) =>
    activeOnlineMediaService.downloadVideoToStaging(req),
  );
  ctx.workerClient.publishNetworkProxyConfig(
    activeNetworkService.getRuntimeProxyConfig(),
  );
  ctx.workerClient.publishShowMissingLinkedFiles(ctx.showMissingLinkedFiles);

  libraryPersistence.retryPendingLibraryCleanups();
  workerEventAndAiCoordinator.bindWorkerRecovery(
    ctx.workerClient,
    activeNetworkService,
  );
  mediaFacade.bindOffscreenRenderers(ctx.workerClient);

  automationCoordinator.initializeGatewayAndScriptRuntime();
  await pluginCoordinator.initializePluginSystem();
  automationCoordinator.constructAndRegisterEmbeddedMcp();
  await pluginCoordinator.seedAndRefreshGlobalPlugins();

  ctx.workerClient.onAssetsChanged(
    workerEventAndAiCoordinator.publishAssetChange,
  );
  ctx.workerClient.onAssetsImported(
    workerEventAndAiCoordinator.publishAssetsImported,
  );
  ctx.workerClient.onLibraryChanged(
    workerEventAndAiCoordinator.publishLibraryChanged,
  );
  ctx.workerClient.onProgress(workerEventAndAiCoordinator.publishProgress);
  ctx.workerClient.onAiProgress(workerEventAndAiCoordinator.publishAiProgress);
  ctx.workerClient.onAiAnalysisCompleted(
    workerEventAndAiCoordinator.publishAiCompleted,
  );
  ctx.workerClient.onAiContentCleared(
    workerEventAndAiCoordinator.publishAiCleared,
  );
  ctx.workerClient.onAiInputReady((event) => {
    void workerEventAndAiCoordinator.enqueueAutoAnalyzeAfterImport(
      event.libraryId,
      [event.assetId],
    );
  });

  libraryRequestPipeline.startSyncAutoScheduler();

  const recentPath = recentLibraryAutoOpenEnabled()
    ? readActiveLibraryPath(
        libraryPersistence.recentLibraryPath(),
        (error) => {
          ctx.logger?.error("recent-library.read", error);
        },
      )
    : null;
  if (recentPath) {
    const restored = await ctx.workerClient.request({
      type: "library.open",
      selectedLibraryPath: recentPath,
    });
    if (!restored.ok || restored.type !== "library.opened") {
      ctx.logger.info(
        "recent-library.unavailable",
        "The recent library could not be reopened.",
        {
          code: restored.ok ? "UNEXPECTED_RESULT" : restored.error.code,
          reason: restored.ok ? undefined : restored.error.reason,
        },
      );
    } else {
      await pluginCoordinator.notifyLibraryOpenedSideEffects({
        libraryId: restored.library.libraryId,
        libraryDirectory: restored.library.libraryPath,
      });
      ctx.logger.info(
        "recent-library.restored",
        "Reopened the recent library and completed plugin activation request.",
        { libraryId: restored.library.libraryId },
      );
    }
  }

  ctx.workerClient.onThumbnailEvent((event) => {
    if (
      event.type === "asset.thumbnail.ready" ||
      (event.type === "asset.thumbnail.batch-ready" && event.ready.length > 0)
    ) {
      embeddingRepo.catchUpLocal(event.libraryId);
    }
    broadcastToWorkspaceWindows(ctx, THUMBNAIL_CHANNEL, event);
  });

  registerSerpentProtocols(ctx, {
    mediaFacade,
    pendingImageSequenceOffers:
      libraryRequestPipeline.pendingImageSequenceOffers,
    ensurePluginCommunityCatalogStore:
      pluginCoordinator.ensurePluginCommunityCatalogStore,
    getPluginActivationCoordinator: pluginCoordinator.getActivationCoordinator,
  });

  if (process.env.SERPENT_LAG_LOG === "1") {
    let lagWindowStart = Date.now();
    const lagTimer = setInterval(() => {
      const now = Date.now();
      const driftMs = now - lagWindowStart - 1_000;
      lagWindowStart = now;
      if (driftMs >= 200) {
        ctx.logger?.info("main.eventLoop.lag", "Main event loop was blocked.", {
          driftMs,
        });
      }
    }, 1_000);
    lagTimer.unref?.();
  }

  libraryRequestPipeline.registerLibraryRequestIpc();
  registerNativeDragIpc(ctx, mediaFacade);
  automationCoordinator.registerScriptIpc();
  pluginCoordinator.registerPluginManagerIpc();
  registerShellAndSettingsIpc(ctx, {
    preferencesRepo,
    onlineNetworkFacade,
    appUpdateCoordinator,
    windowCoordinator,
    extensionCoordinator,
    pluginCoordinator,
    desktopUserStateStore,
  });
  registerMultiWindowIpc(ctx, windowCoordinator, desktopUserStateStore);

  windowCoordinator.installCurrentApplicationMenu();
  registerWindowControls({
    getMainWindow: () => ctx.windowRouter.lastFocusedWindow() ?? ctx.mainWindow,
    isAuthorizedSender: (sender) => isAuthorizedWindowSender(ctx, sender),
    getVisibleWindowCount: () => getVisibleWorkspaceWindows(ctx).length,
    logger: ctx.logger,
  });
  preferencesRepo.applyStartupPreferencesOnLaunch();

  await windowCoordinator.createMainWindow();
  await automationCoordinator.initializeMcpServer();

  ctx.windowsTray = createWindowsTray({
    getMainWindow: () =>
      ctx.windowRouter.lastFocusedWindow() ??
      ctx.windowRouter.windows()[0] ??
      ctx.mainWindow,
    onQuit: () => app.quit(),
    locale: ctx.appLocale,
  });

  await extensionCoordinator.startExtensionServer(uploadStagingRoot);
  mediaFacade.initializePreviewCache();
  ctx.startupComplete = true;
}

app.setName("Serpent");

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("browser-window-created", (_event, window) => {
    windowCoordinator.suppressWindowDuringUpdateHandoff(window);
  });

  app.on("second-instance", (event, commandLine) => {
    windowCoordinator.handleSecondInstance(event, commandLine);
  });

  app
    .whenReady()
    .then(startApplication)
    .catch((error: unknown) => {
      ctx.logger?.error("main.startup", error);
      dialog.showErrorBox(
        "Serpent could not start",
        toPublicError(error).message,
      );
      app.quit();
    });

  app.on("activate", () => {
    if (
      !shouldHandleSecondaryLaunch({
        updateHandoff: ctx.updateHandoff,
        applicationQuitting: ctx.applicationQuitting,
      })
    ) {
      return;
    }
    if (!ctx.startupComplete) return;
    if (ctx.windowRouter.windows().length === 0) {
      void windowCoordinator.createMainWindow();
    } else {
      windowCoordinator.focusMainWindow();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("will-quit", () => {
    void embeddingRepo.closeLocalIndex()?.catch((error) => {
      ctx.logger?.error("embedding.local-index.close", error, {
        reason: "application-quit",
      });
    });
    void embeddingRepo.closeHttpIndex()?.catch((error) => {
      ctx.logger?.error("embedding.http-index.close", error, {
        reason: "application-quit",
      });
    });
    void libraryPersistence.cleanupAllExternalSources();
    libraryRequestPipeline.stopSyncAutoScheduler();
    ctx.windowsTray?.destroy();
    ctx.windowsTray = undefined;
  });

  // Forge restart and the dev launcher target only the main process.
  if (!app.isPackaged && process.platform !== "win32" && process.env.SERPENT_VITE_PORT) {
    process.on("SIGTERM", () => {
      if (!ctx.applicationQuitting) app.quit();
    });
  }

  app.on("before-quit", (event) => {
    if (!ctx.applicationShutdownPromise) pluginCoordinator.disposePluginCoordinator();
    ctx.applicationQuitting = true;
    windowCoordinator.flushMultiWindowSessionForQuit();
    workerEventAndAiCoordinator.clearAiQueue();
    confirmations.disposeBrokers();
    if (
      ctx.quitAfterShutdown ||
      (!ctx.workerClient &&
        !embeddingRepo.hasInstantiatedIndexes() &&
        !onlineNetworkFacade.hasEmbedHost())
    ) {
      return;
    }
    event.preventDefault();
    if (ctx.applicationShutdownPromise) return;

    mediaFacade.disposeOffscreenRenderer();

    const mcpClose = releaseLoopbackListeners();
    ctx.applicationShutdownPromise = (async (): Promise<void> => {
      const results = await Promise.allSettled([
        mcpClose,
        embeddingRepo.closeLocalIndex(),
        embeddingRepo.closeHttpIndex(),
        onlineNetworkFacade.closeEmbedHost(),
      ]);
      for (const [index, result] of results.entries()) {
        if (result.status !== "rejected") continue;
        const source =
          [
            "automation.mcp.close",
            "embedding.local-index.close",
            "embedding.http-index.close",
          ][index] ?? "application.shutdown.close";
        ctx.logger?.error(source, result.reason, {
          reason: "application-quit",
        });
      }
      try {
        await ctx.workerClient?.shutdown();
      } catch (error) {
        ctx.logger?.error("library.worker.shutdown", error, {
          reason: "application-quit",
        });
      }
      ctx.quitAfterShutdown = true;
      app.exit(0);
    })();
    void ctx.applicationShutdownPromise.catch((error: unknown) => {
      ctx.logger?.error("application.shutdown", error);
      ctx.quitAfterShutdown = true;
      app.exit(0);
    });
  });
}
