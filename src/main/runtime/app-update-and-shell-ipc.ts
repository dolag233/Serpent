import { canPasteIntoLibrary } from "../clipboard-paste-availability";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  nativeImage,
  shell,
  type NativeImage,
} from "electron";

import {
  parseReadAppLogRequest,
  type ReadAppLogResult,
} from "../../shared/app-log";
import type {
  AppUpdateCheckResult,
  AppUpdateInstallResult,
} from "../../shared/app-update";
import type { ShowEditContextMenuResult } from "../../shared/edit-context-menu";
import {
  resolveOpenExternalUrlTarget,
  type OpenExternalUrlResult,
  type RevealAppLogResult,
} from "../../shared/external-url";
import {
  mapSystemLocaleToAppLocale,
  tryParseAppLocaleSync,
} from "../../shared/native-dialog-i18n";
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  saveNetworkProxyInputSchema,
  testNetworkProxyInputSchema,
} from "../../shared/network-settings";
import {
  extractOnlineLinkFromClipboard,
  validateOnlineHttpUrl,
} from "../../shared/online-assets";
import {
  parsePluginInputCapturePublishPayload,
  parsePluginInputCaptureSystemModalPayload,
} from "../../shared/plugin-input-capture-renderer";
import {
  ACTIVE_CONTEXT_CHANNEL,
  APP_LOCALE_CHANNEL,
  APP_UPDATE_CANCEL_CHANNEL,
  APP_UPDATE_CHECK_CHANNEL,
  APP_UPDATE_INSTALL_CHANNEL,
  APP_UPDATE_PROGRESS_CHANNEL,
  APPLICATION_MENU_ITEM_STATE_CHANNEL,
  APPLICATION_SHORTCUTS_ENABLED_CHANNEL,
  ASSET_NATIVE_DRAG_CHANNEL,
  ASSET_NATIVE_DRAG_PRIME_CHANNEL,
  MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL,
  BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL,
  CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL,
  CLIPBOARD_CAN_PASTE_CHANNEL,
  CLIPBOARD_WRITE_TEXT_CHANNEL,
  DESKTOP_STATE_SYNC_CHANNEL,
  LINKED_MISSING_VISIBILITY_CHANNEL,
  NATIVE_EDIT_COMMAND_CHANNEL,
  NATIVE_EDIT_COPY_CHANNEL,
  NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL,
  NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL,
  NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL,
  NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_GET_CHANNEL,
  NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_SAVE_PROXY_CHANNEL,
  NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL,
  NETWORK_SETTINGS_TEST_PROXY_CHANNEL,
  OPEN_EXTERNAL_URL_CHANNEL,
  PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL,
  READ_APP_LOG_CHANNEL,
  REVEAL_APP_LOG_CHANNEL,
  SHORTCUT_BINDINGS_EXPORT_CHANNEL,
  SHORTCUT_BINDINGS_GET_CHANNEL,
  SHORTCUT_BINDINGS_IMPORT_CHANNEL,
  SHORTCUT_BINDINGS_SET_CHANNEL,
  SHOW_EDIT_CONTEXT_MENU_CHANNEL,
  STARTUP_PREFERENCES_GET_CHANNEL,
  STARTUP_PREFERENCES_SET_CHANNEL,
  VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL,
  VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL,
} from "../../shared/protocol/channels";
import {
  parseNativeAssetDragRequest,
  tryParseActiveContext,
} from "../../shared/protocol/requests";
import type {
  ShortcutBindingsSetResult,
  ShortcutFileExportResult,
  ShortcutFileImportResult,
} from "../../shared/shortcut-api";
import type { StartupPreferencesSnapshot } from "../../shared/startup-preferences";
import { appIconImage } from "../app-icon";
import {
  setApplicationMenuCommandChecked,
  setApplicationMenuCommandEnabled,
  setApplicationMenuCommandLabel,
} from "../application-menu";
import {
  createAppUpdateService,
  reapWindowsInstallerStaging,
  type AppUpdateFetch,
  type AppUpdateService,
} from "../app-update-service";
import type { DesktopUserStateStore } from "../desktop-user-state-store";
import { popupEditContextMenu } from "../edit-context-menu";
import { startNativeAssetDrag } from "../native-asset-drag";
import { setViewerVideoShortcutCaptureActive } from "../viewer-video-shortcut-capture";
import { createWindowsInstallerCleanupInvocation } from "../windows-installer-cleanup";
import type { ExtensionServerCoordinator } from "./extension-and-ai-coordinator";
import type {
  MediaArtifactFacade,
  OnlineNetworkFacade,
} from "./media-and-online-facade";
import type { PreferencesAndShortcutsRepository } from "./persistence-repositories";
import type { PluginHostCoordinator } from "./plugin-host-coordinator";
import {
  broadcastToWorkspaceWindows,
  isAuthorizedWindowSender,
  resolveWindowForSender,
  type MainRuntimeContext,
} from "./runtime-context";
import type { MainWindowCoordinator } from "./window-coordinator";

const UPDATE_HANDOFF_EXIT_MS = 8_000;

export function createAppUpdateCoordinator(
  ctx: MainRuntimeContext,
  deps: {
    onlineNetworkFacade: OnlineNetworkFacade;
    releaseLoopbackListeners: () => Promise<void>;
  },
) {
  let appUpdateService: AppUpdateService | undefined;

  function beginUpdateHandoff(): void {
    if (ctx.updateHandoff) return;
    ctx.updateHandoff = true;
    ctx.applicationQuitting = true;
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.hide();
    }
    if (process.platform === "darwin") app.hide();
    void deps.releaseLoopbackListeners();
    const exitTimer = setTimeout(() => {
      app.exit(0);
    }, UPDATE_HANDOFF_EXIT_MS);
    exitTimer.unref();
  }

  async function scheduleWindowsInstallerCleanup(
    installerPath: string,
    installerPid: number,
  ): Promise<void> {
    if (process.platform !== "win32") return;
    const cleanup = createWindowsInstallerCleanupInvocation({
      installerPath,
      installerPid,
      logPath: ctx.appLogPath,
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
        ctx.logger?.error("app-update.cleanup", error, {
          artifactKind: "windows-installer-cleanup",
        });
      });
      cleanupProcess.unref();

      if (
        process.env.SERPENT_E2E === "1" &&
        process.env.SERPENT_E2E_APP_UPDATE_FIXTURE === "1" &&
        process.env.SERPENT_E2E_APP_UPDATE_SPAWN_LOG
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
      ctx.logger?.error("app-update.cleanup", error, {
        artifactKind: "windows-installer-cleanup",
      });
      throw error;
    }
  }

  function createAppUpdateE2eFetch(): AppUpdateFetch | undefined {
    if (
      process.env.SERPENT_E2E !== "1" ||
      process.env.SERPENT_E2E_APP_UPDATE_FIXTURE !== "1"
    ) {
      return undefined;
    }
    const releasePath = process.env.SERPENT_E2E_UPDATE_RELEASE;
    const archivePath = process.env.SERPENT_E2E_UPDATE_ARCHIVE;
    const assetUrl = process.env.SERPENT_E2E_UPDATE_ASSET_URL;
    if (
      !releasePath ||
      !path.isAbsolute(releasePath) ||
      !archivePath ||
      !path.isAbsolute(archivePath) ||
      !assetUrl
    ) {
      return undefined;
    }

    const releaseApiUrl =
      "https://api.github.com/repos/dolag233/Serpent/releases/latest";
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

  async function initializeAppUpdateService(): Promise<void> {
    const updateStagingRoot = path.join(
      app.getPath("userData"),
      "update-staging",
    );
    if (process.platform === "win32") {
      await reapWindowsInstallerStaging(updateStagingRoot, (error) => {
        ctx.logger?.error("app-update.stale-staging", error);
      });
    }
    appUpdateService = createAppUpdateService({
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      platform: process.platform,
      arch: process.arch,
      executablePath: app.getPath("exe"),
      tempDirectory: updateStagingRoot,
      downloadsDirectory: app.getPath("downloads"),
      environment: process.env,
      fetchImpl:
        createAppUpdateE2eFetch() ??
        deps.onlineNetworkFacade.ensureNetworkService().fetch,
      openPath: (filePath) => shell.openPath(filePath),
      showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
      launchInstaller: async (installerPath) => {
        if (process.platform === "win32") {
          if (
            process.env.SERPENT_E2E === "1" &&
            process.env.SERPENT_E2E_APP_UPDATE_FIXTURE === "1"
          ) {
            await scheduleWindowsInstallerCleanup(installerPath, 730241);
          } else {
            const installer = spawn(installerPath, [], {
              detached: true,
              stdio: "ignore",
              windowsHide: true,
            });
            await new Promise<void>((resolve, reject) => {
              const handleSpawnError = (error: Error) => reject(error);
              installer.once("error", handleSpawnError);
              installer.once("spawn", async () => {
                installer.off("error", handleSpawnError);
                if (installer.pid === undefined) {
                  reject(
                    new Error("The Windows installer process has no process ID."),
                  );
                  return;
                }
                installer.unref();
                try {
                  await scheduleWindowsInstallerCleanup(
                    installerPath,
                    installer.pid,
                  );
                  resolve();
                } catch (error) {
                  reject(error);
                }
              });
            });
          }
        } else {
          const openError = await shell.openPath(installerPath);
          if (openError !== "") throw new Error(openError);
        }
        beginUpdateHandoff();
      },
      onDownloadProgress: (progress) => {
        broadcastToWorkspaceWindows(ctx, APP_UPDATE_PROGRESS_CHANNEL, progress);
      },
      logger: ctx.logger,
    });
  }

  return {
    getService: () => appUpdateService,
    initializeAppUpdateService,
    beginUpdateHandoff,
  };
}

export type AppUpdateCoordinator = ReturnType<typeof createAppUpdateCoordinator>;

export function registerNativeDragIpc(
  ctx: MainRuntimeContext,
  mediaFacade: MediaArtifactFacade,
): void {
  ipcMain.on(ASSET_NATIVE_DRAG_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      return;
    }
    const dragWindow = resolveWindowForSender(ctx, event.sender);
    if (!dragWindow || dragWindow.isDestroyed()) {
      return;
    }
    let started = false;
    try {
      const request = parseNativeAssetDragRequest(input);
      started = startNativeAssetDrag({
        cache: mediaFacade.nativeAssetDragCache,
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
      ctx.logger?.info(
        "main.native-asset-drag",
        "Native asset drag was not started.",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
    if (!started) {
      broadcastToWorkspaceWindows(ctx, MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL, {
        active: false,
        sourceWindowId: dragWindow.id,
      });
    }
  });

  ipcMain.on(ASSET_NATIVE_DRAG_PRIME_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      return;
    }
    try {
      const request = parseNativeAssetDragRequest(input);
      void mediaFacade.nativeAssetDragPrimer.primeImmediately(
        request.libraryId,
        request.assetIds,
        "upsert",
      );
    } catch (error) {
      ctx.logger?.info(
        "main.native-asset-drag",
        "Native asset drag was not primed.",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  });
}

export function registerShellAndSettingsIpc(
  ctx: MainRuntimeContext,
  deps: {
    preferencesRepo: PreferencesAndShortcutsRepository;
    onlineNetworkFacade: OnlineNetworkFacade;
    appUpdateCoordinator: AppUpdateCoordinator;
    windowCoordinator: MainWindowCoordinator;
    extensionCoordinator: ExtensionServerCoordinator;
    pluginCoordinator: PluginHostCoordinator;
    desktopUserStateStore: DesktopUserStateStore;
  },
): void {
  ipcMain.handle(
    STARTUP_PREFERENCES_GET_CHANNEL,
    (event): StartupPreferencesSnapshot => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return deps.preferencesRepo.readStartupPreferencesSnapshot();
      }
      return deps.preferencesRepo.readStartupPreferencesSnapshot();
    },
  );

  ipcMain.handle(SHORTCUT_BINDINGS_GET_CHANNEL, (event) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      return deps.preferencesRepo.readShortcutBindingsSnapshot();
    }
    return deps.preferencesRepo.readShortcutBindingsSnapshot();
  });

  ipcMain.handle(
    SHORTCUT_BINDINGS_EXPORT_CHANNEL,
    async (event): Promise<ShortcutFileExportResult> => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { ok: false, error: "unauthorized-sender" };
      }
      return deps.preferencesRepo.exportShortcutBindingsFile();
    },
  );

  ipcMain.handle(
    SHORTCUT_BINDINGS_IMPORT_CHANNEL,
    async (event): Promise<ShortcutFileImportResult> => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { ok: false, error: "unauthorized-sender" };
      }
      return deps.preferencesRepo.importShortcutBindingsFile();
    },
  );

  ipcMain.handle(
    SHORTCUT_BINDINGS_SET_CHANNEL,
    (event, input: unknown): ShortcutBindingsSetResult => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info("ipc.shortcuts", "Rejected shortcut update.", {
          code: "unauthorized-sender",
        });
        return {
          ok: false,
          bindings: deps.preferencesRepo.readShortcutBindingsSnapshot(),
          error: "unauthorized-sender",
        };
      }
      try {
        return deps.preferencesRepo.storeShortcutBindings(input);
      } catch (error) {
        ctx.logger?.error("shortcuts.store", error);
        return {
          ok: false,
          bindings: deps.preferencesRepo.readShortcutBindingsSnapshot(),
          error: "shortcut-save-failed",
        };
      }
    },
  );

  ipcMain.handle(
    STARTUP_PREFERENCES_SET_CHANNEL,
    (event, input: unknown): StartupPreferencesSnapshot => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info(
          "ipc.startup-preferences",
          "Rejected startup preference update.",
          { code: "unauthorized-sender" },
        );
        return deps.preferencesRepo.readStartupPreferencesSnapshot();
      }
      try {
        return deps.preferencesRepo.storeStartupPreferences(input);
      } catch (error) {
        ctx.logger?.error("startup.login-item", error);
        return {
          ...deps.preferencesRepo.readStartupPreferencesSnapshot(),
          registrationFailed: true,
        };
      }
    },
  );

  ipcMain.handle(NETWORK_SETTINGS_GET_CHANNEL, (event) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      return DEFAULT_NETWORK_SETTINGS_SNAPSHOT;
    }
    return deps.onlineNetworkFacade.ensureNetworkService().getSnapshot();
  });

  ipcMain.handle(NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL, (event) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      return null;
    }
    let bookmark: { title?: string; url?: string } | null;
    try {
      bookmark = clipboard.readBookmark?.() ?? null;
    } catch {
      bookmark = null;
    }
    return extractOnlineLinkFromClipboard(
      clipboard.readText(),
      clipboard.readHTML(),
      bookmark,
    );
  });

  ipcMain.handle(
    NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL,
    async (event, rawUrl: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return null;
      }
      if (typeof rawUrl !== "string") return null;
      const valid = validateOnlineHttpUrl(rawUrl);
      if (!valid) return null;
      const resolved = await deps.onlineNetworkFacade
        .ensureOnlineMediaService()
        .resolveUrl({ url: valid });
      if (!resolved.ok) return null;
      return {
        url: resolved.url,
        ...(resolved.title ? { title: resolved.title } : {}),
        kind: resolved.kind,
      };
    },
  );

  ipcMain.handle(
    NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL,
    async (event, rawEmbedUrl: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return null;
      }
      if (typeof rawEmbedUrl !== "string") return null;
      return deps.onlineNetworkFacade.resolveEmbedFrameUrl(rawEmbedUrl);
    },
  );

  ipcMain.handle(
    NETWORK_SETTINGS_SAVE_PROXY_CHANNEL,
    async (event, input: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { ok: false, code: "unauthorized-sender" } as const;
      }
      const parsed = saveNetworkProxyInputSchema.safeParse(input);
      if (!parsed.success) {
        return {
          ok: false,
          code: "invalid-proxy-host",
          snapshot: deps.onlineNetworkFacade.ensureNetworkService().getSnapshot(),
        } as const;
      }
      return deps.onlineNetworkFacade
        .ensureNetworkService()
        .saveProxy(parsed.data);
    },
  );

  ipcMain.handle(
    NETWORK_SETTINGS_TEST_PROXY_CHANNEL,
    async (event, input: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { ok: false, code: "unauthorized-sender" } as const;
      }
      const parsed = testNetworkProxyInputSchema.safeParse(input ?? {});
      if (!parsed.success) {
        return { ok: false, code: "invalid-test-url" } as const;
      }
      return deps.onlineNetworkFacade
        .ensureNetworkService()
        .testProxyConnection(parsed.data);
    },
  );

  ipcMain.handle(
    NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL,
    (event, input: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { ok: false, code: "unauthorized-sender" } as const;
      }
      const allow = Boolean(
        typeof input === "object" && input !== null && "allowAnyWebpage" in input
          ? (input as { allowAnyWebpage?: unknown }).allowAnyWebpage
          : false,
      );
      return deps.onlineNetworkFacade
        .ensureNetworkService()
        .setAllowAnyWebpage(allow);
    },
  );

  ipcMain.handle(
    NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL,
    (event, input: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { ok: false, code: "unauthorized-sender" } as const;
      }
      const domain =
        typeof input === "object" &&
        input !== null &&
        "domain" in input &&
        typeof (input as { domain?: unknown }).domain === "string"
          ? (input as { domain: string }).domain
          : "";
      return deps.onlineNetworkFacade
        .ensureNetworkService()
        .addTrustedDomain(domain);
    },
  );

  ipcMain.handle(
    NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL,
    (event, input: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { ok: false, code: "unauthorized-sender" } as const;
      }
      const domain =
        typeof input === "object" &&
        input !== null &&
        "domain" in input &&
        typeof (input as { domain?: unknown }).domain === "string"
          ? (input as { domain: string }).domain
          : "";
      return deps.onlineNetworkFacade
        .ensureNetworkService()
        .removeTrustedDomain(domain);
    },
  );

  ipcMain.handle(
    APP_UPDATE_CHECK_CHANNEL,
    async (event): Promise<AppUpdateCheckResult> => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info("ipc.app-update", "Rejected update check request.", {
          code: "unauthorized-sender",
        });
        return { ok: false, status: "error", code: "unauthorized-sender" };
      }
      const service = deps.appUpdateCoordinator.getService();
      if (service === undefined) {
        return { ok: false, status: "error", code: "service-unavailable" };
      }
      return service.checkForUpdates();
    },
  );

  ipcMain.handle(
    APP_UPDATE_INSTALL_CHANNEL,
    async (event): Promise<AppUpdateInstallResult> => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info("ipc.app-update", "Rejected update install request.", {
          code: "unauthorized-sender",
        });
        return { ok: false, status: "error", code: "unauthorized-sender" };
      }
      const service = deps.appUpdateCoordinator.getService();
      if (service === undefined) {
        return { ok: false, status: "error", code: "service-unavailable" };
      }
      const result = await service.downloadAndInstall();
      if (result.ok && result.action === "installer-opened") {
        deps.appUpdateCoordinator.beginUpdateHandoff();
        setImmediate(() => {
          app.quit();
        });
      }
      return result;
    },
  );

  ipcMain.on(APP_UPDATE_CANCEL_CHANNEL, (event) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      ctx.logger?.info("ipc.app-update", "Rejected update cancel request.", {
        code: "unauthorized-sender",
      });
      return;
    }
    deps.appUpdateCoordinator.getService()?.cancelDownload();
  });

  ipcMain.handle(
    OPEN_EXTERNAL_URL_CHANNEL,
    async (event, input: unknown): Promise<OpenExternalUrlResult> => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info(
          "ipc.open-external-url",
          "Rejected open-external-url request.",
          { code: "unauthorized_sender" },
        );
        return { ok: false, code: "unauthorized_sender" };
      }
      const resolved = resolveOpenExternalUrlTarget(input);
      if (!resolved.ok) {
        ctx.logger?.info(
          "ipc.open-external-url",
          "Rejected open-external-url request.",
          { code: resolved.code },
        );
        return resolved;
      }
      try {
        await shell.openExternal(resolved.url);
        return { ok: true };
      } catch (error) {
        ctx.logger?.error("ipc.open-external-url", error, {
          code: "shell_failure",
        });
        return { ok: false, code: "shell_failure" };
      }
    },
  );

  ipcMain.handle(CLIPBOARD_CAN_PASTE_CHANNEL, (event) =>
    isAuthorizedWindowSender(ctx, event.sender) && canPasteIntoLibrary(clipboard));

  ipcMain.handle(
    CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL,
    (event, input: unknown): boolean => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return false;
      }
      const dataUrl =
        typeof input === "object" && input !== null && "dataUrl" in input
          ? (input as { dataUrl?: unknown }).dataUrl
          : undefined;
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
        return false;
      }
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
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return false;
      }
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

  ipcMain.handle(REVEAL_APP_LOG_CHANNEL, (event): RevealAppLogResult => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      ctx.logger?.info(
        "ipc.reveal-app-log",
        "Rejected reveal-app-log request.",
        { code: "unauthorized_sender" },
      );
      return { ok: false, code: "unauthorized_sender" };
    }
    if (!ctx.appLogPath || !existsSync(ctx.appLogPath)) {
      ctx.logger?.info("ipc.reveal-app-log", "App log file missing.", {
        code: "log_missing",
      });
      return { ok: false, code: "log_missing" };
    }
    try {
      shell.showItemInFolder(ctx.appLogPath);
      return { ok: true };
    } catch (error) {
      ctx.logger?.error("ipc.reveal-app-log", error, {
        code: "shell_failure",
      });
      return { ok: false, code: "shell_failure" };
    }
  });

  ipcMain.handle(
    READ_APP_LOG_CHANNEL,
    (event, input: unknown): ReadAppLogResult => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info("ipc.read-app-log", "Rejected read-app-log request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const request = parseReadAppLogRequest(input);
      if (!request) {
        ctx.logger?.info(
          "ipc.read-app-log",
          "Rejected malformed app-log filter.",
          { code: "malformed_request" },
        );
        return { ok: false, code: "malformed_request" };
      }
      if (!ctx.appLogPath || !existsSync(ctx.appLogPath)) {
        ctx.logger?.info("ipc.read-app-log", "App log file missing.", {
          code: "log_missing",
        });
        return { ok: false, code: "log_missing" };
      }
      try {
        return {
          ok: true,
          entries:
            ctx.logger?.readRecent(500, {
              redactPaths: true,
              automationCorrelationId: request.automationCorrelationId,
            }) ?? [],
          fileName: path.basename(ctx.appLogPath),
        };
      } catch (error) {
        ctx.logger?.error("ipc.read-app-log", error, {
          code: "read_failure",
        });
        return { ok: false, code: "read_failure" };
      }
    },
  );

  ipcMain.handle(
    SHOW_EDIT_CONTEXT_MENU_CHANNEL,
    (event, input: unknown): ShowEditContextMenuResult => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info(
          "ipc.show-edit-context-menu",
          "Rejected edit context menu.",
          { code: "unauthorized_sender" },
        );
        return { ok: false, code: "unauthorized_sender" };
      }
      const targetWindow = resolveWindowForSender(ctx, event.sender);
      const targetContents = targetWindow?.webContents ?? event.sender;
      const result = popupEditContextMenu(targetContents, input);
      if (!result.ok) {
        ctx.logger?.info(
          "ipc.show-edit-context-menu",
          "Rejected edit context menu.",
          { code: result.code },
        );
      }
      return result;
    },
  );

  ipcMain.handle(NATIVE_EDIT_COPY_CHANNEL, (event): void => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const targetWindow = resolveWindowForSender(ctx, event.sender);
    (targetWindow?.webContents ?? event.sender).copy();
  });

  ipcMain.handle(NATIVE_EDIT_COMMAND_CHANNEL, (event, input: unknown): void => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const targetWindow = resolveWindowForSender(ctx, event.sender);
    const targetContents = targetWindow?.webContents ?? event.sender;
    if (input === "paste") targetContents.paste();
    if (input === "select-all") targetContents.selectAll();
    if (input === "cut") targetContents.cut();
  });

  ctx.appLocale = mapSystemLocaleToAppLocale(app.getLocale());

  ipcMain.on(APP_LOCALE_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      ctx.logger?.info("ipc.app-locale", "Rejected app-locale update.", {
        code: "unauthorized_sender",
      });
      return;
    }
    const parsed = tryParseAppLocaleSync(input);
    if (!parsed.ok) {
      ctx.logger?.info("ipc.app-locale", "Dropped malformed app-locale update.", {
        code: parsed.code,
        issuePaths: parsed.issuePaths,
      });
      return;
    }
    ctx.appLocale = parsed.locale;
    deps.windowCoordinator.installCurrentApplicationMenu();
    ctx.windowsTray?.updateLocale(ctx.appLocale);
  });

  ipcMain.handle(LINKED_MISSING_VISIBILITY_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    if (typeof input !== "boolean") return;
    ctx.showMissingLinkedFiles = input;
    ctx.workerClient?.publishShowMissingLinkedFiles(input);
    setApplicationMenuCommandChecked("library.show-missing-linked", input);
  });

  ipcMain.handle(APPLICATION_MENU_ITEM_STATE_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      return;
    }
    const record = input as {
      command?: unknown;
      enabled?: unknown;
      label?: unknown;
    } | null;
    if (record === null || typeof record !== "object") return;
    if (typeof record.command !== "string") return;
    if (typeof record.enabled === "boolean") {
      setApplicationMenuCommandEnabled(record.command, record.enabled);
    }
    if (
      typeof record.label === "string" &&
      record.label.length > 0 &&
      record.label.length <= 200
    ) {
      setApplicationMenuCommandLabel(record.command, record.label);
    }
  });

  ipcMain.on(ACTIVE_CONTEXT_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      ctx.logger?.info("ipc.active-context", "Rejected active-context update.", {
        code: "unauthorized_sender",
      });
      return;
    }
    const parsed = tryParseActiveContext(input);
    if (!parsed.ok) {
      ctx.logger?.info(
        "ipc.active-context",
        "Dropped malformed active-context update.",
        {
          code: parsed.code,
          issuePaths: parsed.issuePaths,
        },
      );
      return;
    }
    const senderWindow = resolveWindowForSender(ctx, event.sender);
    if (senderWindow !== undefined) {
      ctx.windowRouter.setContext(senderWindow.id, parsed.context);
      deps.extensionCoordinator.recordActiveBrowseContext(
        senderWindow.id,
        parsed.context,
      );
    }
  });

  ipcMain.on(BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const enabled =
      typeof input === "object" &&
      input !== null &&
      "enabled" in input &&
      Boolean((input as { enabled?: unknown }).enabled);
    deps.windowCoordinator.setWindowBrowseShortcutsEnabled(
      event.sender.id,
      enabled,
    );
  });

  ipcMain.on(APPLICATION_SHORTCUTS_ENABLED_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const enabled =
      typeof input === "object" &&
      input !== null &&
      "enabled" in input &&
      Boolean((input as { enabled?: unknown }).enabled);
    deps.windowCoordinator.setWindowApplicationShortcutsEnabled(
      event.sender.id,
      enabled,
    );
  });

  ipcMain.on(DESKTOP_STATE_SYNC_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const senderWindow = resolveWindowForSender(ctx, event.sender);
    if (senderWindow !== undefined) {
      deps.desktopUserStateStore.setForWindowFromRenderer(
        senderWindow.id,
        input,
      );
    } else {
      deps.desktopUserStateStore.setFromRenderer(input);
    }
  });

  ipcMain.on(VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const active =
      typeof input === "object" &&
      input !== null &&
      "active" in input &&
      (input as { active?: unknown }).active === true;
    deps.windowCoordinator.setViewerEscapeActive(event.sender.id, active);
  });

  ipcMain.on(VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL, (event, input: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const scope =
      typeof input === "object" &&
      input !== null &&
      "scope" in input &&
      (input as { scope?: unknown }).scope === "viewer.audio"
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
      deps.preferencesRepo.readShortcutBindingsSnapshot(),
      scope,
    );
  });

  ipcMain.on(PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL, (event, payload: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) {
      ctx.logger?.info(
        "ipc.plugin-input-capture",
        "Rejected input capture event.",
        { code: "unauthorized_sender" },
      );
      return;
    }
    const parsed = parsePluginInputCapturePublishPayload(payload);
    if (parsed === null) return;
    const result = deps.pluginCoordinator
      .getInputCaptureBroker()
      ?.publish(parsed);
    if (result === "queued") {
      deps.pluginCoordinator.schedulePluginInputCaptureFlush();
    }
    if (result === "released") {
      deps.pluginCoordinator.publishPluginInputCaptureSessionsToRenderer();
    }
  });

  ipcMain.on(
    PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL,
    (event, payload: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info(
          "ipc.plugin-input-capture",
          "Rejected system modal seam.",
          { code: "unauthorized_sender" },
        );
        return;
      }
      const parsed = parsePluginInputCaptureSystemModalPayload(payload);
      if (parsed === null) return;
      deps.pluginCoordinator
        .getInputCaptureBroker()
        ?.setSystemModalActive(parsed.active);
    },
  );
}
