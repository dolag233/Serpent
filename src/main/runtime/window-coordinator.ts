import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  screen,
  shell,
  type WebContents,
} from "electron";

import { matchBrowseKeyboardShortcut } from "../../shared/browse-keyboard-shortcuts";
import {
  computeCascadedNewWindowBounds,
  NEW_WINDOW_CASCADE_OFFSET_PX,
  type ScreenWorkArea,
  type TransferredWorkspaceTabPayload,
  type WindowBootstrapState,
  type WindowBounds,
  type WindowLayoutSnapshot,
  type WindowPersistedRecord,
} from "../../shared/multi-window";
import { validateOnlineHttpUrl } from "../../shared/online-assets";
import type { PluginInputCaptureBroker } from "../../shared/plugin-input-capture";
import {
  APPLICATION_MENU_COMMAND_CHANNEL,
  MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL,
  MULTI_WINDOW_COUNT_CHANGED_CHANNEL,
  MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL,
  SHELL_NOTIFY_CHANNEL,
  SHELL_SWIPE_CHANNEL,
  VIEWER_ESCAPE_REQUEST_CHANNEL,
  WINDOW_FOCUS_CHANNEL,
} from "../../shared/protocol/channels";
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
  shouldHideWindowOnClose,
  shouldUseFramelessTitleBar,
} from "../../shared/window-controls";
import { appIconImage } from "../app-icon";
import {
  installApplicationMenu,
  setApplicationMenuCommandChecked,
} from "../application-menu";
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
  multiWindowSessionFilePath,
  readPersistedMultiWindowSession,
  resolveStartupWindowSpecs,
  writePersistedMultiWindowSession,
} from "../multi-window-session-store";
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
import type { readShortcutBindings } from "../shortcut-bindings-store";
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
  setWindowsApplicationShortcutAcceleratorsEnabled,
  setWindowsBrowseShortcutAcceleratorsEnabled,
} from "../viewer-video-shortcut-menu";
import { sendToLiveWebContents } from "../web-contents-send";
import { bindWindowStateEvents } from "../window-controls";
import { ONLINE_WEB_PARTITION } from "./media-and-online-facade";
import {
  getVisibleWorkspaceWindows,
  type MainRuntimeContext,
} from "./runtime-context";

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

const SESSION_PERSIST_DEBOUNCE_MS = 180;

export interface MainWindowBoundsConfig {
  readonly defaultWidth: number;
  readonly defaultHeight: number;
  readonly minWidth: number;
  readonly minHeight: number;
}

export interface WorkspaceWindowRuntimeMeta {
  readonly windowId: number;
  readonly windowSessionId: string;
  isPrimary: boolean;
  normalBounds: WindowBounds;
  layout: WindowLayoutSnapshot | null;
  initialTransferredTab: TransferredWorkspaceTabPayload | null;
  initialLocation: WindowBootstrapState["initialLocation"];
  hasUnsavedDrafts: boolean;
  unsavedSummary: string | null;
  closeConfirmed: boolean;
  explicitlyClosedByUser: boolean;
  hiddenToTray: boolean;
}

export interface CreateWorkspaceWindowOptions {
  readonly windowSessionId?: string;
  readonly isPrimary?: boolean;
  readonly bounds?: WindowBounds;
  readonly hasExplicitPosition?: boolean;
  readonly maximized?: boolean;
  readonly alwaysOnTop?: boolean;
  readonly initialLayout?: WindowLayoutSnapshot | null;
  readonly initialTransferredTab?: TransferredWorkspaceTabPayload | null;
  readonly initialLocation?: WindowBootstrapState["initialLocation"];
  readonly focus?: boolean;
  readonly waitForFullMount?: boolean;
}

type TrayTaggedBrowserWindow = BrowserWindow & {
  __serpentHiddenToTray?: boolean;
};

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
  const windowMetaById = new Map<number, WorkspaceWindowRuntimeMeta>();
  const browseShortcutsEnabledByContentsId = new Map<number, boolean>();
  const appShortcutsEnabledByContentsId = new Map<number, boolean>();
  const windowClosedListeners = new Set<(windowId: number) => void>();
  const devNetworkChangedContentsIds = new Set<number>();

  let defaultSessionDownloadGuardAttached = false;
  let devWebRequestErrorHookAttached = false;
  let persistTimer: NodeJS.Timeout | undefined;
  let quitSessionFlushed = false;

  function sessionStorePath(): string {
    return multiWindowSessionFilePath(app.getPath("userData"));
  }

  function getMinSize(): { width: number; height: number } {
    return {
      width: deps.bounds.minWidth,
      height: deps.bounds.minHeight,
    };
  }

  function getDisplayWorkAreas(): {
    displays: ScreenWorkArea[];
    primaryWorkArea: ScreenWorkArea;
  } {
    const primaryWorkArea = screen.getPrimaryDisplay().workArea;
    const displays = screen.getAllDisplays().map((display) => display.workArea);
    return {
      displays: displays.length > 0 ? displays : [primaryWorkArea],
      primaryWorkArea,
    };
  }

  function buildPersistedRecords(options?: {
    preserveClosingLastWindow?: WorkspaceWindowRuntimeMeta;
  }): WindowPersistedRecord[] {
    const records: WindowPersistedRecord[] = [];
    for (const meta of windowMetaById.values()) {
      if (meta.explicitlyClosedByUser) continue;
      const win = ctx.windowRouter.window(meta.windowId);
      if (!win || win.isDestroyed()) continue;
      records.push({
        windowSessionId: meta.windowSessionId,
        isPrimary: meta.isPrimary,
        bounds: meta.normalBounds,
        maximized: win.isMaximized(),
        alwaysOnTop: win.isAlwaysOnTop(),
        ...(meta.layout ? { layout: meta.layout } : {}),
      });
    }
    if (records.length === 0 && options?.preserveClosingLastWindow) {
      const closing = options.preserveClosingLastWindow;
      const closingWin = ctx.windowRouter.window(closing.windowId);
      records.push({
        windowSessionId: closing.windowSessionId,
        isPrimary: true,
        bounds: closing.normalBounds,
        maximized: closingWin && !closingWin.isDestroyed() ? closingWin.isMaximized() : false,
        alwaysOnTop:
          closingWin && !closingWin.isDestroyed() ? closingWin.isAlwaysOnTop() : false,
        ...(closing.layout ? { layout: closing.layout } : {}),
      });
    }
    if (records.length > 0 && !records.some((record) => record.isPrimary)) {
      records[0] = {
        ...records[0]!,
        isPrimary: true,
      };
    }
    return records;
  }

  function persistMultiWindowSessionNow(options?: {
    preserveClosingLastWindow?: WorkspaceWindowRuntimeMeta;
  }): void {
    if (quitSessionFlushed) return;
    if (persistTimer !== undefined) {
      clearTimeout(persistTimer);
      persistTimer = undefined;
    }
    const records = buildPersistedRecords(options);
    writePersistedMultiWindowSession(sessionStorePath(), records, {
      onError: (error) => {
        ctx.logger?.error("multi-window.session-write", error);
      },
    });
  }

  function schedulePersistMultiWindowSession(): void {
    if (quitSessionFlushed || ctx.applicationQuitting) return;
    if (persistTimer !== undefined) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = undefined;
      persistMultiWindowSessionNow();
    }, SESSION_PERSIST_DEBOUNCE_MS);
    persistTimer.unref?.();
  }

  function flushMultiWindowSessionForQuit(): void {
    if (quitSessionFlushed) return;
    if (persistTimer !== undefined) {
      clearTimeout(persistTimer);
      persistTimer = undefined;
    }
    const records = buildPersistedRecords();
    if (records.length > 0) {
      writePersistedMultiWindowSession(sessionStorePath(), records, {
        onError: (error) => {
          ctx.logger?.error("multi-window.session-flush-quit", error);
        },
      });
    }
    quitSessionFlushed = true;
  }

  function installOsShellJumpEntries(): void {
    const newWindowLabel = ctx.appLocale === "zh-CN" ? "新建窗口" : "New Window";
    if (process.platform === "darwin") {
      try {
        app.dock?.setMenu(
          Menu.buildFromTemplate([
            {
              label: newWindowLabel,
              click: () => {
                void openCascadedWorkspaceWindow();
              },
            },
          ]),
        );
      } catch {
        // Ignore Dock menu failures in headless environments.
      }
    } else if (process.platform === "win32") {
      try {
        const launchArgs = app.isPackaged
          ? "--new-window"
          : `${JSON.stringify(app.getAppPath())} --new-window`;
        app.setUserTasks?.([
          {
            program: process.execPath,
            arguments: launchArgs,
            iconPath: process.execPath,
            iconIndex: 0,
            title: newWindowLabel,
            description: newWindowLabel,
          },
        ]);
      } catch {
        // Ignore taskbar User Tasks errors on unsupported Windows shells.
      }
    }
  }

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
      onNewWindowFallback: () => {
        void openCascadedWorkspaceWindow();
      },
    });
    installOsShellJumpEntries();
  }

  function refreshApplicationMenuRecentLibraries(): void {
    if (process.platform !== "darwin") return;
    installCurrentApplicationMenu();
  }

  function setHiddenToTrayFlag(
    window: BrowserWindow,
    meta: WorkspaceWindowRuntimeMeta | undefined,
    hidden: boolean,
  ): void {
    if (meta) meta.hiddenToTray = hidden;
    (window as TrayTaggedBrowserWindow).__serpentHiddenToTray = hidden;
  }

  function isWorkspaceWindowTargetable(window: BrowserWindow): boolean {
    if (window.isDestroyed() || window.isMinimized()) return false;
    if (!ctx.windowRouter.window(window.id)) return false;
    const meta = windowMetaById.get(window.id);
    if (meta?.hiddenToTray || (window as TrayTaggedBrowserWindow).__serpentHiddenToTray) {
      return false;
    }
    const e2eHiddenMode =
      process.env.SERPENT_E2E === "1" &&
      (process.env.SERPENT_E2E_HIDE_WINDOW === "1" ||
        process.env.SERPENT_E2E_RENDERING_MODE === "offscreen");
    return window.isVisible() || e2eHiddenMode;
  }

  function markLogicalWindowFocus(window: BrowserWindow): void {
    if (window.isDestroyed()) return;
    ctx.windowRouter.markFocused(window.id);
    ctx.mainWindow = window;
    deps.desktopUserStateStore.markFocusedWindow(window.id);
    deps.onWindowFocusedForExtension(window.id);
    setApplicationMenuCommandChecked(
      "window.toggle-always-on-top",
      window.isAlwaysOnTop(),
    );
    const contentsId = window.webContents.id;
    setWindowsBrowseShortcutAcceleratorsEnabled(
      browseShortcutsEnabledByContentsId.get(contentsId) ?? true,
    );
    setWindowsApplicationShortcutAcceleratorsEnabled(
      appShortcutsEnabledByContentsId.get(contentsId) ?? true,
    );
  }

  function activateWorkspaceWindow(windowId: number): void {
    const target = ctx.windowRouter.window(windowId);
    if (!target || target.isDestroyed()) return;
    const meta = windowMetaById.get(windowId);
    markLogicalWindowFocus(target);

    const e2eShowInactive =
      process.env.SERPENT_E2E === "1" &&
      process.env.SERPENT_E2E_SHOW_INACTIVE === "1";
    const e2eHideWindow =
      process.env.SERPENT_E2E === "1" &&
      process.env.SERPENT_E2E_HIDE_WINDOW === "1" &&
      !e2eShowInactive;
    if (e2eHideWindow) {
      setHiddenToTrayFlag(target, meta, false);
      return;
    }
    if (target.isMinimized()) target.restore();
    setHiddenToTrayFlag(target, meta, false);
    if (!target.isVisible()) {
      if (e2eShowInactive) target.showInactive();
      else target.show();
    }
    if (!e2eShowInactive) {
      target.focus();
    }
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
        ? (ctx.windowRouter.lastFocusedWindow() ??
          ctx.windowRouter.windows()[0] ??
          ctx.mainWindow)
        : (ctx.windowRouter.window(windowId) ??
          BrowserWindow.getAllWindows().find((window) => window.id === windowId));
    if (!target || target.isDestroyed()) return false;
    const meta = windowMetaById.get(target.id);
    setHiddenToTrayFlag(target, meta, false);
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
    markLogicalWindowFocus(target);
    return true;
  }

  function focusMainWindow(): boolean {
    const target =
      ctx.windowRouter.lastFocusedWindow() ??
      ctx.windowRouter.windows()[0] ??
      ctx.mainWindow;
    return focusSerpentWindow(
      target && !target.isDestroyed() ? target.id : undefined,
    );
  }

  function handleSecondInstance(
    _event?: unknown,
    commandLine?: readonly string[],
  ): void {
    if (
      !shouldHandleSecondaryLaunch({
        updateHandoff: ctx.updateHandoff,
        applicationQuitting: ctx.applicationQuitting,
      })
    ) {
      return;
    }
    if (Array.isArray(commandLine) && commandLine.includes("--new-window")) {
      void openCascadedWorkspaceWindow();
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
    const placement = pickIsolatedWindowPlacement(
      displays,
      primaryDisplayId,
      defaultSize,
    );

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

  function buildDevUrlWithSessionId(
    baseDevUrl: string,
    windowSessionId: string,
  ): string {
    try {
      const parsed = new URL(baseDevUrl);
      parsed.searchParams.set("windowSessionId", windowSessionId);
      return parsed.toString();
    } catch {
      const separator = baseDevUrl.includes("?") ? "&" : "?";
      return `${baseDevUrl}${separator}windowSessionId=${encodeURIComponent(windowSessionId)}`;
    }
  }

  function ensureSharedSessionHooks(window: BrowserWindow): void {
    if (!defaultSessionDownloadGuardAttached) {
      defaultSessionDownloadGuardAttached = true;
      window.webContents.session.on("will-download", (event, item) => {
        if (item.getURL().startsWith("serpent-plugin:")) event.preventDefault();
      });
    }
    if (ctx.devServerUrl && !devWebRequestErrorHookAttached) {
      devWebRequestErrorHookAttached = true;
      const devOrigin = new URL(ctx.devServerUrl).origin;
      window.webContents.session.webRequest.onErrorOccurred(
        { urls: [`${devOrigin}/*`] },
        (details) => {
          if (
            details.webContentsId !== undefined &&
            details.resourceType === "script" &&
            details.error === "net::ERR_NETWORK_CHANGED"
          ) {
            devNetworkChangedContentsIds.add(details.webContentsId);
          }
        },
      );
    }
  }

  async function createWorkspaceWindow(
    options: CreateWorkspaceWindowOptions = {},
  ): Promise<BrowserWindow> {
    const { defaultWidth, defaultHeight, minWidth, minHeight } = deps.bounds;
    const existingWindows = ctx.windowRouter.windows();
    const hasPrimaryAlready = [...windowMetaById.values()].some(
      (candidate) =>
        candidate.isPrimary &&
        !candidate.explicitlyClosedByUser &&
        ctx.windowRouter.window(candidate.windowId) !== undefined,
    );
    const isPrimary =
      options.isPrimary ?? (!hasPrimaryAlready && existingWindows.length === 0);
    const windowSessionId =
      options.windowSessionId ?? (isPrimary ? "primary" : `win-${randomUUID()}`);
    const shouldFocus = options.focus ?? true;
    const waitForFullMount = options.waitForFullMount ?? false;

    const devIcon = appIconImage();
    if (process.platform === "darwin" && devIcon && existingWindows.length === 0) {
      app.dock?.setIcon(devIcon);
    }

    const linuxRoundedCorners = shouldUseLinuxRoundedCorners();
    const initialWidth = options.bounds?.width ?? defaultWidth;
    const initialHeight = options.bounds?.height ?? defaultHeight;
    const hasExplicitPosition =
      options.hasExplicitPosition ?? Boolean(options.bounds);

    const window = new BrowserWindow({
      width: initialWidth,
      height: initialHeight,
      ...(hasExplicitPosition && options.bounds
        ? { x: options.bounds.x, y: options.bounds.y }
        : {}),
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

    const initialBounds = window.getBounds();
    const meta: WorkspaceWindowRuntimeMeta = {
      windowId: window.id,
      windowSessionId,
      isPrimary,
      normalBounds: options.bounds ?? initialBounds,
      layout: options.initialLayout ?? null,
      initialTransferredTab: options.initialTransferredTab ?? null,
      initialLocation: options.initialLocation ?? null,
      hasUnsavedDrafts: false,
      unsavedSummary: null,
      closeConfirmed: false,
      explicitlyClosedByUser: false,
      hiddenToTray: false,
    };

    windowMetaById.set(window.id, meta);
    ctx.windowRouter.register(window);
    broadcastWindowCount();
    if (shouldFocus || ctx.mainWindow === undefined || ctx.mainWindow.isDestroyed()) {
      ctx.mainWindow = window;
      ctx.windowRouter.markFocused(window.id);
      deps.desktopUserStateStore.markFocusedWindow(window.id);
      deps.onWindowFocusedForExtension(window.id);
    }

    if (linuxRoundedCorners) attachLinuxRoundedCorners(window);
    if (shouldHideApplicationMenuBar(process.platform)) {
      window.setAutoHideMenuBar(true);
      window.setMenuBarVisibility(false);
    }
    if (options.alwaysOnTop) {
      window.setAlwaysOnTop(true);
    }

    ensureSharedSessionHooks(window);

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

    const contentsId = window.webContents.id;
    attachRendererDiagnostics(window);

    const showWindowIfAllowed = (): void => {
      if (window.isDestroyed()) return;
      const e2eShowInactive =
        process.env.SERPENT_E2E === "1" &&
        process.env.SERPENT_E2E_SHOW_INACTIVE === "1";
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
        setHiddenToTrayFlag(window, meta, false);
        if (options.maximized && !window.isMaximized()) {
          window.maximize();
        }
        if (!window.isVisible()) {
          if (e2eShowInactive || !shouldFocus) window.showInactive();
          else window.show();
        } else if (shouldFocus && !e2eShowInactive) {
          window.focus();
        }
      } else if (options.maximized && !window.isMaximized()) {
        window.maximize();
      }
    };

    const updateNormalBounds = (): void => {
      if (window.isDestroyed()) return;
      if (
        !window.isMaximized() &&
        !window.isMinimized() &&
        !window.isFullScreen()
      ) {
        meta.normalBounds = window.getBounds();
      }
      schedulePersistMultiWindowSession();
    };

    window.on("move", updateNormalBounds);
    window.on("resize", updateNormalBounds);
    window.on("maximize", schedulePersistMultiWindowSession);
    window.on("unmaximize", schedulePersistMultiWindowSession);
    window.on("always-on-top-changed", schedulePersistMultiWindowSession);
    window.on("show", () => {
      setHiddenToTrayFlag(window, meta, false);
    });

    window.on("ready-to-show", showWindowIfAllowed);

    window.on("close", (event) => {
      if (!ctx.applicationQuitting) {
        if (meta.hasUnsavedDrafts && !meta.closeConfirmed) {
          event.preventDefault();
          activateWorkspaceWindow(window.id);
          sendToLiveWebContents(
            window.webContents,
            MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL,
            { summary: meta.unsavedSummary },
          );
          return;
        }
        const visibleCount = getVisibleWorkspaceWindows(ctx).length;
        if (shouldHideWindowOnClose(process.platform, visibleCount)) {
          event.preventDefault();
          meta.closeConfirmed = false;
          meta.hasUnsavedDrafts = false;
          for (const sibling of ctx.windowRouter.windows()) {
            if (sibling.id === window.id || sibling.isDestroyed()) continue;
            const siblingMeta = windowMetaById.get(sibling.id);
            if (siblingMeta?.hiddenToTray) {
              siblingMeta.closeConfirmed = true;
              siblingMeta.hasUnsavedDrafts = false;
              siblingMeta.explicitlyClosedByUser = true;
              sibling.destroy();
            }
          }
          setHiddenToTrayFlag(window, meta, true);
          window.hide();
          return;
        }
        // User explicitly closed this window while not quitting the application.
        // If other workspace windows remain open, remove this closed window from
        // the persisted multi-window session immediately; if this is the final
        // window closing, preserve its latest bounds/layout as the primary record.
        const otherOpenCount = ctx.windowRouter
          .windows()
          .filter((candidate) => candidate.id !== window.id).length;
        meta.explicitlyClosedByUser = true;
        if (otherOpenCount >= 1) {
          persistMultiWindowSessionNow();
        } else {
          persistMultiWindowSessionNow({ preserveClosingLastWindow: meta });
        }
      }
      viewerEscapeActiveContents.delete(contentsId);
      clearViewerVideoShortcutCapture(contentsId);
    });

    window.on("closed", () => {
      const closedId = meta.windowId;
      const closedMeta = windowMetaById.get(closedId);
      windowMetaById.delete(closedId);
      browseShortcutsEnabledByContentsId.delete(contentsId);
      appShortcutsEnabledByContentsId.delete(contentsId);
      devNetworkChangedContentsIds.delete(contentsId);
      ctx.windowRouter.unregister(closedId);
      deps.onMainWindowClosedForExtension(closedId);
      deps.desktopUserStateStore.removeWindow(closedId);

      const remaining = ctx.windowRouter.windows();
      broadcastWindowCount();
      if (closedMeta?.isPrimary && remaining.length > 0) {
        const promotedWin = remaining[0]!;
        const nextPrimaryMeta = windowMetaById.get(promotedWin.id);
        if (nextPrimaryMeta) {
          nextPrimaryMeta.isPrimary = true;
          sendToLiveWebContents(
            promotedWin.webContents,
            MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL,
            { isPrimary: true },
          );
          schedulePersistMultiWindowSession();
        }
      }

      const nextActive =
        ctx.windowRouter.lastFocusedWindow() ?? remaining[0] ?? undefined;
      ctx.mainWindow = nextActive;
      if (nextActive && !nextActive.isDestroyed()) {
        deps.desktopUserStateStore.markFocusedWindow(nextActive.id);
      }

      for (const listener of windowClosedListeners) {
        try {
          listener(closedId);
        } catch {
          // Listener cleanup should never disrupt window teardown.
        }
      }
    });

    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());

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
          focusedFrame.frameTreeNodeId !==
            window.webContents.mainFrame.frameTreeNodeId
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
    bindWindowStateEvents(window);

    window.on("swipe", (_event, direction) => {
      sendToLiveWebContents(window.webContents, SHELL_SWIPE_CHANNEL, direction);
    });

    const publishWindowFocus = () => {
      if (window.isDestroyed()) return;
      if (window.isFocused()) {
        markLogicalWindowFocus(window);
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
        sendToLiveWebContents(window.webContents, SHELL_NOTIFY_CHANNEL, {
          severity: "warning",
          mode: "toast",
          message:
            "插件授权设置已重置，原设置已备份；如需使用插件，请重新授权。",
        });
      }
    });

    if (ctx.devServerUrl) {
      const targetDevUrl = buildDevUrlWithSessionId(
        ctx.devServerUrl,
        windowSessionId,
      );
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
          if (waitForFullMount) {
            dialog.showErrorBox("Serpent renderer failed to load", detail);
          }
        },
      );

      if (waitForFullMount) {
        try {
          await loadRendererDevUrl(window, targetDevUrl, ctx.logger, {
            consumeNetworkChange: () => {
              const changed = devNetworkChangedContentsIds.has(contentsId);
              devNetworkChangedContentsIds.delete(contentsId);
              return changed;
            },
            onNavigated: () => {
              const visibleBefore = window.isVisible();
              showWindowIfAllowed();
              ctx.logger?.info(
                "main.window.dev-navigation",
                "Renderer navigation completed.",
                {
                  windowId: window.id,
                  windowSessionId,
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
        try {
          await window.loadURL(targetDevUrl);
        } catch (firstError) {
          ctx.logger?.error("main.window.secondary-dev-load-retry", firstError, {
            windowSessionId,
          });
          await new Promise((resolve) => setTimeout(resolve, 200));
          if (!window.isDestroyed()) {
            await window.loadURL(targetDevUrl);
          }
        }
        showWindowIfAllowed();
      }
    } else {
      await window.loadFile(
        path.join(
          ctx.mainBundleDirectory,
          `../renderer/${ctx.viteRendererName}/index.html`,
        ),
        {
          query: { windowSessionId },
        },
      );
      showWindowIfAllowed();
    }

    schedulePersistMultiWindowSession();
    return window;
  }

  async function createMainWindow(): Promise<void> {
    const { defaultWidth, defaultHeight } = deps.bounds;
    const isolatedPlacement = resolveE2eIsolatedPlacement({
      width: defaultWidth,
      height: defaultHeight,
    });
    const { displays, primaryWorkArea } = getDisplayWorkAreas();
    const minSize = getMinSize();

    const persisted = readPersistedMultiWindowSession(sessionStorePath(), {
      onError: (error) => {
        ctx.logger?.error("multi-window.session-read", error);
      },
    });

    const fallbackWidth = Math.min(defaultWidth, primaryWorkArea.width);
    const fallbackHeight = Math.min(defaultHeight, primaryWorkArea.height);
    const defaultBounds: WindowBounds = isolatedPlacement ?? {
      x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - fallbackWidth) / 2),
      y: Math.round(
        primaryWorkArea.y + (primaryWorkArea.height - fallbackHeight) / 2,
      ),
      width: fallbackWidth,
      height: fallbackHeight,
    };

    const specs = resolveStartupWindowSpecs({
      persisted: persisted?.windows ?? null,
      displays,
      primaryWorkArea,
      defaultBounds,
      defaultHasExplicitPosition: Boolean(isolatedPlacement),
      minSize,
    });

    const createdWindows: BrowserWindow[] = [];
    for (const [index, spec] of specs.entries()) {
      const win = await createWorkspaceWindow({
        windowSessionId: spec.windowSessionId,
        isPrimary: spec.isPrimary,
        bounds: spec.bounds,
        hasExplicitPosition: spec.hasExplicitPosition,
        maximized: spec.maximized,
        alwaysOnTop: spec.alwaysOnTop,
        initialLayout: spec.layout ?? null,
        focus: index === 0,
        waitForFullMount: true,
      });
      createdWindows.push(win);
    }

    const primaryWindow = createdWindows[0];
    if (primaryWindow && !primaryWindow.isDestroyed()) {
      markLogicalWindowFocus(primaryWindow);
    }
  }

  function getWindowMeta(
    windowId: number,
  ): WorkspaceWindowRuntimeMeta | undefined {
    return windowMetaById.get(windowId);
  }

  function getWindowNormalBounds(windowId: number): WindowBounds {
    const meta = windowMetaById.get(windowId);
    if (meta) return meta.normalBounds;
    const win = ctx.windowRouter.window(windowId);
    if (win && !win.isDestroyed()) return win.getBounds();
    const { primaryWorkArea } = getDisplayWorkAreas();
    const width = Math.min(deps.bounds.defaultWidth, primaryWorkArea.width);
    const height = Math.min(deps.bounds.defaultHeight, primaryWorkArea.height);
    return {
      x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - width) / 2),
      y: Math.round(primaryWorkArea.y + (primaryWorkArea.height - height) / 2),
      width,
      height,
    };
  }

  function computeNewWindowCascadedBounds(sourceWindowId?: number): WindowBounds {
    const { displays, primaryWorkArea } = getDisplayWorkAreas();
    const minSize = getMinSize();
    const sourceWindow =
      (sourceWindowId !== undefined
        ? ctx.windowRouter.window(sourceWindowId)
        : undefined) ??
      ctx.windowRouter.lastFocusedWindow() ??
      ctx.windowRouter.windows()[0] ??
      ctx.mainWindow;
    if (!sourceWindow || sourceWindow.isDestroyed()) {
      const width = Math.min(deps.bounds.defaultWidth, primaryWorkArea.width);
      const height = Math.min(deps.bounds.defaultHeight, primaryWorkArea.height);
      return {
        x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - width) / 2),
        y: Math.round(primaryWorkArea.y + (primaryWorkArea.height - height) / 2),
        width,
        height,
      };
    }
    const sourceNormalBounds = getWindowNormalBounds(sourceWindow.id);
    return computeCascadedNewWindowBounds(
      sourceNormalBounds,
      displays,
      primaryWorkArea,
      NEW_WINDOW_CASCADE_OFFSET_PX,
      minSize,
    );
  }

  async function openCascadedWorkspaceWindow(options?: {
    sourceWindowId?: number;
    initialLocation?: WindowBootstrapState["initialLocation"];
    initialLayout?: WindowLayoutSnapshot | null;
  }): Promise<BrowserWindow> {
    if (
      process.platform === "win32" &&
      !options?.initialLocation &&
      getVisibleWorkspaceWindows(ctx).length === 0
    ) {
      const hiddenTrayWindow = ctx.windowRouter
        .windows()
        .find((candidate) => !candidate.isDestroyed() && windowMetaById.get(candidate.id)?.hiddenToTray);
      if (hiddenTrayWindow) {
        focusSerpentWindow(hiddenTrayWindow.id);
        return hiddenTrayWindow;
      }
    }
    const sourceWindow =
      (options?.sourceWindowId !== undefined
        ? ctx.windowRouter.window(options.sourceWindowId)
        : undefined) ??
      ctx.windowRouter.lastFocusedWindow() ??
      ctx.windowRouter.windows()[0] ??
      ctx.mainWindow;
    const sourceMeta = sourceWindow
      ? windowMetaById.get(sourceWindow.id)
      : undefined;
    const hasOpenWindows = ctx.windowRouter.windows().length > 0;
    const bounds = computeNewWindowCascadedBounds(sourceWindow?.id);
    return createWorkspaceWindow({
      bounds,
      hasExplicitPosition: hasOpenWindows,
      initialLocation: options?.initialLocation ?? null,
      initialLayout: options?.initialLayout ?? sourceMeta?.layout ?? null,
      focus: true,
    });
  }

  function consumeWindowBootstrapState(
    windowId: number,
  ): WindowBootstrapState | null {
    const win = ctx.windowRouter.window(windowId);
    const meta = windowMetaById.get(windowId);
    if (!win || win.isDestroyed() || !meta) return null;
    const snapshot: WindowBootstrapState = {
      windowId: win.id,
      windowSessionId: meta.windowSessionId,
      isPrimary: meta.isPrimary,
      windowCount: ctx.windowRouter.windows().length,
      alwaysOnTop: win.isAlwaysOnTop(),
      initialLayout: meta.layout,
      initialTransferredTab: meta.initialTransferredTab,
      initialLocation: meta.initialLocation,
    };
    return snapshot;
  }

  function broadcastWindowCount(): void {
    const windows = ctx.windowRouter.windows();
    const payload = { windowCount: windows.length };
    for (const win of windows) {
      if (!win.isDestroyed()) {
        sendToLiveWebContents(
          win.webContents,
          MULTI_WINDOW_COUNT_CHANGED_CHANNEL,
          payload,
        );
      }
    }
  }

  function ackWindowBootstrapState(windowId: number): void {
    const meta = windowMetaById.get(windowId);
    if (!meta) return;
    meta.initialTransferredTab = null;
    meta.initialLocation = null;
  }

  function promptUnsavedWindowClose(windowId: number): void {
    const win = ctx.windowRouter.window(windowId);
    const meta = windowMetaById.get(windowId);
    if (!win || win.isDestroyed() || !meta) return;
    activateWorkspaceWindow(win.id);
    sendToLiveWebContents(
      win.webContents,
      MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL,
      { summary: meta.unsavedSummary },
    );
  }

  function updateWindowLayout(
    windowId: number,
    layout: WindowLayoutSnapshot,
  ): void {
    const meta = windowMetaById.get(windowId);
    if (!meta) return;
    meta.layout = layout;
    schedulePersistMultiWindowSession();
  }

  function setWindowCloseGuardState(
    windowId: number,
    dirty: boolean,
    summary: string | null,
  ): void {
    const meta = windowMetaById.get(windowId);
    if (!meta) return;
    meta.hasUnsavedDrafts = dirty;
    meta.unsavedSummary = dirty ? summary : null;
    if (!dirty) {
      meta.closeConfirmed = false;
    }
  }

  function confirmWindowClose(windowId: number): void {
    const win = ctx.windowRouter.window(windowId);
    const meta = windowMetaById.get(windowId);
    if (!win || win.isDestroyed()) return;
    if (meta) {
      meta.closeConfirmed = true;
      meta.hasUnsavedDrafts = false;
      meta.unsavedSummary = null;
    }
    win.close();
  }

  function destroyEmptiedSourceWindow(windowId: number): void {
    const win =
      ctx.windowRouter.window(windowId) ??
      BrowserWindow.fromId(windowId) ??
      undefined;
    const meta = windowMetaById.get(windowId);
    if (meta) {
      meta.closeConfirmed = true;
      meta.hasUnsavedDrafts = false;
      meta.explicitlyClosedByUser = true;
    }
    persistMultiWindowSessionNow();
    if (win && !win.isDestroyed()) {
      setTimeout(() => {
        if (!win.isDestroyed()) {
          win.close();
        }
      }, 20);
    }
  }

  function setWindowBrowseShortcutsEnabled(
    contentsId: number,
    enabled: boolean,
  ): void {
    browseShortcutsEnabledByContentsId.set(contentsId, enabled);
    const activeWindow =
      ctx.windowRouter.lastFocusedWindow() ?? ctx.mainWindow;
    if (!activeWindow || activeWindow.isDestroyed()) {
      setWindowsBrowseShortcutAcceleratorsEnabled(enabled);
      return;
    }
    if (activeWindow.webContents.id === contentsId) {
      setWindowsBrowseShortcutAcceleratorsEnabled(enabled);
    }
  }

  function setWindowApplicationShortcutsEnabled(
    contentsId: number,
    enabled: boolean,
  ): void {
    appShortcutsEnabledByContentsId.set(contentsId, enabled);
    const activeWindow =
      ctx.windowRouter.lastFocusedWindow() ?? ctx.mainWindow;
    if (!activeWindow || activeWindow.isDestroyed()) {
      setWindowsApplicationShortcutAcceleratorsEnabled(enabled);
      return;
    }
    if (activeWindow.webContents.id === contentsId) {
      setWindowsApplicationShortcutAcceleratorsEnabled(enabled);
    }
  }

  function onWorkspaceWindowClosed(
    listener: (windowId: number) => void,
  ): () => void {
    windowClosedListeners.add(listener);
    return () => {
      windowClosedListeners.delete(listener);
    };
  }

  function createNativeDialogHost(preferredWindow?: BrowserWindow): NativeDialogHost {
    return {
      getLocale: () => ctx.appLocale,
      getMainWindow: () => {
        if (preferredWindow && !preferredWindow.isDestroyed()) {
          return preferredWindow;
        }
        return (
          ctx.windowRouter.lastFocusedWindow() ??
          (ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow : null)
        );
      },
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
    createWorkspaceWindow,
    openCascadedWorkspaceWindow,
    computeNewWindowCascadedBounds,
    consumeWindowBootstrapState,
    ackWindowBootstrapState,
    promptUnsavedWindowClose,
    getWindowMeta,
    getWindowNormalBounds,
    getDisplayWorkAreas,
    getMinSize,
    updateWindowLayout,
    setWindowCloseGuardState,
    confirmWindowClose,
    destroyEmptiedSourceWindow,
    activateWorkspaceWindow,
    isWorkspaceWindowTargetable,
    setWindowBrowseShortcutsEnabled,
    setWindowApplicationShortcutsEnabled,
    schedulePersistMultiWindowSession,
    flushMultiWindowSessionForQuit,
    onWorkspaceWindowClosed,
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
