import path from "node:path";

import {
  app,
  BrowserWindow,
  dialog,
  screen,
  shell,
  type WebContents,
} from "electron";

import { matchBrowseKeyboardShortcut } from "../../shared/browse-keyboard-shortcuts";
import type { PluginInputCaptureBroker } from "../../shared/plugin-input-capture";
import { validateOnlineHttpUrl } from "../../shared/online-assets";
import {
  APPLICATION_MENU_COMMAND_CHANNEL,
  SHELL_NOTIFY_CHANNEL,
  SHELL_SWIPE_CHANNEL,
  VIEWER_ESCAPE_REQUEST_CHANNEL,
  WINDOW_FOCUS_CHANNEL,
} from "../../shared/protocol/channels";
import {
  type readShortcutBindings,
} from "../shortcut-bindings-store";
import { shortcutPlatformFromProcess } from "../../shared/shortcut-bindings";
import {
  shouldHandleSecondaryLaunch,
  shouldShowMainWindowOnReady,
} from "../../shared/startup-preferences";
import {
  matchViewerVideoLetterShortcut,
  viewerShortcutRepeatForward,
} from "../../shared/viewer-video-shortcuts";
import {
  shouldHideApplicationMenuBar,
  shouldUseFramelessTitleBar,
} from "../../shared/window-controls";
import { appIconImage } from "../app-icon";
import { installApplicationMenu } from "../application-menu";
import { forwardBrowseShortcut } from "../browse-shortcut-forward";
import type { DesktopUserStateStore } from "../desktop-user-state-store";
import { loadRendererDevUrl } from "../dev-renderer-load";
import { pickIsolatedWindowPlacement } from "../e2e-isolated-window";
import type { E2eRenderingPolicy } from "../e2e-rendering-policy";
import {
  attachLinuxRoundedCorners,
  linuxRoundedWindowOptions,
  shouldUseLinuxRoundedCorners,
} from "../linux-window-corners";
import {
  selectImportSources as selectImportSourcesDialog,
  selectLibraryDirectory,
  selectOpenFile,
  selectPluginPackage,
  selectSavePath,
  type NativeDialogHost,
} from "../native-dialogs";
import {
  logRendererConsoleMessage,
  logRendererProcessGone,
  logRendererResponsive,
  logRendererUnresponsive,
} from "../renderer-diagnostics";
import {
  clearViewerVideoShortcutCapture,
  isViewerVideoShortcutContentsActive,
  viewerShortcutScopeForContents,
} from "../viewer-video-shortcut-capture";
import { forwardViewerVideoShortcut } from "../viewer-video-shortcut-forward";
import {
  forwardApplicationShortcutToWindow,
  isWindowsApplicationShortcut,
  matchWindowsApplicationShortcut,
} from "../viewer-video-shortcut-menu";
import { sendToLiveWebContents } from "../web-contents-send";
import { bindWindowMaximizedEvents } from "../window-controls";
import { ONLINE_WEB_PARTITION } from "./media-and-online-facade";
import type { MainRuntimeContext } from "./runtime-context";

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

export interface MainWindowBoundsConfig {
  readonly defaultWidth: number;
  readonly defaultHeight: number;
  readonly minWidth: number;
  readonly minHeight: number;
}

export function createMainWindowCoordinator(
  ctx: MainRuntimeContext,
  deps: {
    bounds: MainWindowBoundsConfig;
    e2eRenderingPolicy: E2eRenderingPolicy;
    desktopUserStateStore: DesktopUserStateStore;
    configureOnlineWebSession: () => void;
    readShortcutBindingsSnapshot: () => ReturnType<typeof readShortcutBindings>;
    nativeMenuRecentLibraries: () => { path: string; name: string }[];
    getPluginInputCaptureBroker: () => PluginInputCaptureBroker | undefined;
    publishPluginInputCaptureSessionsToRenderer: () => void;
    onWindowFocusedForExtension: (windowId: number) => void;
    onMainWindowClosedForExtension: (windowId: number) => void;
  },
) {
  const viewerEscapeActiveContents = new Set<number>();
  const viewerEscapeParentByGuestId = new Map<number, WebContents>();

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
      const consumed = await frame.executeJavaScript(DISPATCH_EMBEDDED_ESCAPE_SCRIPT);
      if (consumed !== true) requestViewerEscape(viewerContents);
    } catch {
      requestViewerEscape(viewerContents);
    }
  }

  function setViewerEscapeActive(contentsId: number, active: boolean): void {
    if (active) viewerEscapeActiveContents.add(contentsId);
    else viewerEscapeActiveContents.delete(contentsId);
  }

  function installCurrentApplicationMenu(
    shortcutBindings: ReturnType<typeof readShortcutBindings> = deps.readShortcutBindingsSnapshot(),
  ): void {
    installApplicationMenu({
      locale: ctx.appLocale,
      recentLibraries: deps.nativeMenuRecentLibraries(),
      shortcutBindings,
    });
  }

  function refreshApplicationMenuRecentLibraries(): void {
    if (process.platform !== "darwin") return;
    installCurrentApplicationMenu();
  }

  function focusSerpentWindow(windowId?: number): boolean {
    if (
      !shouldHandleSecondaryLaunch({
        updateHandoff: ctx.updateHandoff,
        applicationQuitting: ctx.applicationQuitting,
      })
    ) {
      return false;
    }
    const target =
      windowId === undefined
        ? ctx.mainWindow
        : BrowserWindow.getAllWindows().find((window) => window.id === windowId);
    if (!target || target.isDestroyed()) return false;
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
    return true;
  }

  function focusMainWindow(): boolean {
    return focusSerpentWindow(
      ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow.id : undefined,
    );
  }

  function handleSecondInstance(): void {
    if (
      !shouldHandleSecondaryLaunch({
        updateHandoff: ctx.updateHandoff,
        applicationQuitting: ctx.applicationQuitting,
      })
    ) {
      return;
    }
    focusMainWindow();
  }

  function suppressWindowDuringUpdateHandoff(window: BrowserWindow): void {
    if (
      shouldHandleSecondaryLaunch({
        updateHandoff: ctx.updateHandoff,
        applicationQuitting: ctx.applicationQuitting,
      })
    ) {
      return;
    }
    if (!window.isDestroyed()) window.hide();
    window.once("ready-to-show", () => {
      if (
        !window.isDestroyed() &&
        !shouldHandleSecondaryLaunch({
          updateHandoff: ctx.updateHandoff,
          applicationQuitting: ctx.applicationQuitting,
        })
      ) {
        window.hide();
      }
    });
  }

  function resolveE2eIsolatedPlacement(defaultSize: {
    width: number;
    height: number;
  }): { x: number; y: number; width: number; height: number } | undefined {
    if (process.env.SERPENT_E2E_ISOLATED !== "1") return undefined;

    const displays = screen.getAllDisplays().map((display) => ({
      id: display.id,
      bounds: display.bounds,
    }));
    const primaryDisplayId = screen.getPrimaryDisplay().id;
    const placement = pickIsolatedWindowPlacement(displays, primaryDisplayId, defaultSize);

    if (placement) {
      ctx.logger?.info(
        "e2e.isolated-window",
        "Placing the E2E window on a secondary display so it does not steal foreground focus.",
        { ...placement },
      );
      return placement;
    }

    ctx.logger?.info(
      "e2e.isolated-window",
      "SERPENT_E2E_ISOLATED=1 was set but no secondary display was detected; " +
        "falling back to the primary display. The E2E window will steal " +
        "foreground focus on this machine (documented limitation of Serpent-a1b).",
      { displayCount: displays.length },
    );
    return undefined;
  }

  function attachRendererDiagnostics(window: BrowserWindow): void {
    window.webContents.on("console-message", (details) => {
      logRendererConsoleMessage(
        ctx.logger,
        details.level,
        details.message,
        details.lineNumber,
        details.sourceId,
      );
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      logRendererProcessGone(ctx.logger, window.id, details);
    });
    window.webContents.on("unresponsive", () => {
      logRendererUnresponsive(ctx.logger, window.id);
    });
    window.webContents.on("responsive", () => {
      logRendererResponsive(ctx.logger, window.id);
    });
  }

  async function createMainWindow(): Promise<void> {
    const { defaultWidth, defaultHeight, minWidth, minHeight } = deps.bounds;
    const isolatedPlacement = resolveE2eIsolatedPlacement({
      width: defaultWidth,
      height: defaultHeight,
    });

    const devIcon = appIconImage();
    if (process.platform === "darwin" && devIcon) {
      app.dock?.setIcon(devIcon);
    }

    const linuxRoundedCorners = shouldUseLinuxRoundedCorners();
    const window = new BrowserWindow({
      width: isolatedPlacement?.width ?? defaultWidth,
      height: isolatedPlacement?.height ?? defaultHeight,
      ...(isolatedPlacement ? { x: isolatedPlacement.x, y: isolatedPlacement.y } : {}),
      minWidth,
      minHeight,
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
              titleBarStyle: "hidden" as const,
            }
          : {}),
      ...(linuxRoundedCorners ? linuxRoundedWindowOptions() : {}),
      webPreferences: {
        preload: path.join(ctx.mainBundleDirectory, "index.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: true,
        ...(deps.e2eRenderingPolicy.offscreen
          ? { offscreen: true, backgroundThrottling: false }
          : deps.e2eRenderingPolicy.disableBackgroundThrottling
            ? { backgroundThrottling: false }
            : {}),
      },
    });

    ctx.mainWindow = window;
    if (linuxRoundedCorners) attachLinuxRoundedCorners(window);

    window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
      deps.configureOnlineWebSession();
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

    window.webContents.on("did-attach-webview", (_event, guestWebContents) => {
      const viewerContents = window.webContents;
      viewerEscapeParentByGuestId.set(guestWebContents.id, viewerContents);
      const forwardViewerEscape = (event: Electron.Event, input: Electron.Input) => {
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
        void dispatchEscapeToEmbeddedFrame(guestWebContents, viewerContents, true);
      };
      guestWebContents.on("before-input-event", forwardViewerEscape);
      guestWebContents.once("destroyed", () => {
        guestWebContents.removeListener("before-input-event", forwardViewerEscape);
        viewerEscapeParentByGuestId.delete(guestWebContents.id);
      });
      guestWebContents.setWindowOpenHandler(({ url }) => {
        const safe = validateOnlineHttpUrl(url);
        if (safe) void shell.openExternal(safe);
        return { action: "deny" };
      });
      guestWebContents.on("will-navigate", (navEvent, targetUrl) => {
        if (targetUrl === "about:blank") {
          try {
            guestWebContents.setAudioMuted(true);
            guestWebContents.stop();
          } catch {
            // Ignore destroyed webContents.
          }
          return;
        }
        if (!validateOnlineHttpUrl(targetUrl)) navEvent.preventDefault();
      });
    });

    const mainContentsId = window.webContents.id;
    attachRendererDiagnostics(window);

    const showMainWindowIfAllowed = (): void => {
      const e2eShowInactive =
        process.env.SERPENT_E2E === "1" && process.env.SERPENT_E2E_SHOW_INACTIVE === "1";
      if (
        shouldShowMainWindowOnReady({
          updateHandoff: ctx.updateHandoff,
          applicationQuitting: ctx.applicationQuitting,
          e2eHideWindow:
            process.env.SERPENT_E2E === "1" &&
            process.env.SERPENT_E2E_HIDE_WINDOW === "1" &&
            !e2eShowInactive,
        })
      ) {
        if (window.isVisible()) return;
        if (e2eShowInactive) window.showInactive();
        else window.show();
      }
    };

    window.on("ready-to-show", showMainWindowIfAllowed);
    window.on("close", () => {
      viewerEscapeActiveContents.delete(window.webContents.id);
      clearViewerVideoShortcutCapture(mainContentsId);
    });
    window.on("closed", () => {
      if (ctx.mainWindow === window) {
        deps.onMainWindowClosedForExtension(window.id);
        deps.desktopUserStateStore.reset();
        ctx.mainWindow = undefined;
      }
    });

    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.session.on("will-download", (event, item) => {
      if (item.getURL().startsWith("serpent-plugin:")) event.preventDefault();
    });

    window.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" && input.type !== "keyUp") return;
      const captureType = input.type === "keyUp" ? "keyup" : "keydown";
      const captureResult = deps.getPluginInputCaptureBroker()?.publish({
        target: { scope: "application" },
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
      if (captureResult === "delivered" || captureResult === "queued") {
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
        input.type === "keyDown" &&
        !input.isAutoRepeat &&
        !input.isComposing &&
        !input.alt &&
        !input.shift &&
        input.code === "KeyB" &&
        (process.platform === "darwin"
          ? input.meta && !input.control
          : input.control && !input.meta)
      ) {
        event.preventDefault();
        window.webContents.send(
          APPLICATION_MENU_COMMAND_CHANNEL,
          "window.toggle-side-panels",
        );
        return;
      }
      if (shouldHideApplicationMenuBar(process.platform)) {
        const appAction =
          input.type === "keyDown"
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
        const repeatedAppAction =
          input.type === "keyDown" && input.isAutoRepeat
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
          bindings: deps.readShortcutBindingsSnapshot(),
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
      const bindings = deps.readShortcutBindingsSnapshot();
      const platform = shortcutPlatformFromProcess(process.platform);
      const action = matchViewerVideoLetterShortcut(
        viewerInput,
        bindings,
        platform,
        viewerScope,
      );
      const repeatedViewerAction =
        input.type === "keyDown" && input.isAutoRepeat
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

    void window.webContents.setVisualZoomLevelLimits(1, 1);
    if (shouldUseFramelessTitleBar(process.platform)) {
      bindWindowMaximizedEvents(window);
    }
    window.on("swipe", (_event, direction) => {
      sendToLiveWebContents(window.webContents, SHELL_SWIPE_CHANNEL, direction);
    });

    const publishWindowFocus = () => {
      if (window.isDestroyed()) return;
      if (window.isFocused()) {
        deps.onWindowFocusedForExtension(window.id);
      }
      sendToLiveWebContents(window.webContents, WINDOW_FOCUS_CHANNEL, {
        focused: window.isFocused(),
      });
    };
    window.on("focus", publishWindowFocus);
    window.on("blur", () => {
      deps.getPluginInputCaptureBroker()?.releaseForWindowBlur();
      publishWindowFocus();
    });
    window.once("ready-to-show", publishWindowFocus);
    window.webContents.once("did-finish-load", () => {
      deps.publishPluginInputCaptureSessionsToRenderer();
      if (ctx.pendingPluginDeviceStateRecoveryNotice) {
        ctx.pendingPluginDeviceStateRecoveryNotice = false;
        window.webContents.send(SHELL_NOTIFY_CHANNEL, {
          severity: "warning",
          mode: "toast",
          message: "插件授权设置已重置，原设置已备份；如需使用插件，请重新授权。",
        });
      }
    });

    if (ctx.devServerUrl) {
      let devModuleNetworkChanged = false;
      const devOrigin = new URL(ctx.devServerUrl).origin;
      const devSession = window.webContents.session;
      devSession.webRequest.onErrorOccurred({ urls: [`${devOrigin}/*`] }, (details) => {
        if (
          details.webContentsId === window.webContents.id &&
          details.resourceType === "script" &&
          details.error === "net::ERR_NETWORK_CHANGED"
        ) {
          devModuleNetworkChanged = true;
        }
      });
      window.once("closed", () => {
        devSession.webRequest.onErrorOccurred(null);
      });
      window.webContents.on(
        "did-fail-load",
        (_event, errorCode, errorDescription, validatedURL) => {
          if (errorCode === -3) return;
          const detail = [
            `Failed to load renderer (${errorCode}): ${errorDescription}`,
            validatedURL ? `URL: ${validatedURL}` : null,
            "If the window is black after npm start, a Vite port conflict is likely.",
            "Use `npm start` (auto free port) or free the process on 5173.",
          ]
            .filter(Boolean)
            .join("\n");
          ctx.logger?.error("main.window.load", detail);
          dialog.showErrorBox("Serpent renderer failed to load", detail);
        },
      );
      try {
        await loadRendererDevUrl(window, ctx.devServerUrl, ctx.logger, {
          consumeNetworkChange: () => {
            const changed = devModuleNetworkChanged;
            devModuleNetworkChanged = false;
            return changed;
          },
          onNavigated: () => {
            const visibleBefore = window.isVisible();
            showMainWindowIfAllowed();
            ctx.logger?.info(
              "main.window.dev-navigation",
              "Renderer navigation completed.",
              {
                visibleBefore,
                visibleAfter: window.isVisible(),
              },
            );
          },
        });
      } catch (error) {
        ctx.logger?.error("main.window.dev-load", error);
        dialog.showErrorBox(
          "Serpent renderer failed to load",
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    } else {
      await window.loadFile(
        path.join(
          ctx.mainBundleDirectory,
          `../renderer/${ctx.viteRendererName}/index.html`,
        ),
      );
    }
  }

  function createNativeDialogHost(): NativeDialogHost {
    return {
      getLocale: () => ctx.appLocale,
      getMainWindow: () => ctx.mainWindow ?? null,
      isE2e: () => !app.isPackaged && process.env.SERPENT_E2E === "1",
    };
  }

  async function selectAutomationScriptToOpen(): Promise<string | undefined> {
    return selectOpenFile(
      createNativeDialogHost(),
      "openAutomationScript",
      process.env.SERPENT_E2E_OPEN_AUTOMATION_SCRIPT,
      [{ name: "Serpent scripts", extensions: ["serpent.js", "serpent.ts"] }],
    );
  }

  async function selectAutomationScriptToSave(): Promise<string | undefined> {
    return selectSavePath(
      createNativeDialogHost(),
      "saveAutomationScript",
      process.env.SERPENT_E2E_SAVE_AUTOMATION_SCRIPT,
      {
        defaultPath: "Untitled.serpent.ts",
        filters: [{ name: "Serpent scripts", extensions: ["serpent.js", "serpent.ts"] }],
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

  return {
    createMainWindow,
    focusMainWindow,
    focusSerpentWindow,
    handleSecondInstance,
    suppressWindowDuringUpdateHandoff,
    setViewerEscapeActive,
    installCurrentApplicationMenu,
    refreshApplicationMenuRecentLibraries,
    createNativeDialogHost,
    selectAutomationScriptToOpen,
    selectAutomationScriptToSave,
    selectImportSources,
    selectDirectory,
    selectPluginPackageForInstall,
  };
}

export type MainWindowCoordinator = ReturnType<typeof createMainWindowCoordinator>;
