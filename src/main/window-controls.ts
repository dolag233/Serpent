import { BrowserWindow, ipcMain, screen, type WebContents } from "electron";

import {
  WINDOW_ALWAYS_ON_TOP_CHANNEL,
  WINDOW_CONTROL_CHANNEL,
  WINDOW_EDGE_RESIZE_CHANNEL,
  WINDOW_GET_BOUNDS_CHANNEL,
  WINDOW_MAXIMIZED_CHANNEL,
  WINDOW_SET_BOUNDS_CHANNEL,
} from "../shared/protocol/channels";
import {
  parseWindowControlRequest,
  shouldHideWindowOnClose,
  shouldUseFramelessTitleBar,
  type WindowAlwaysOnTopStateEvent,
  type WindowControlAction,
  type WindowControlResult,
  type WindowMaximizedStateEvent,
} from "../shared/window-controls";
import {
  parseWindowEdgeResizeRequest,
  parseWindowSetBoundsRequest,
  type WindowEdgeResizeResult,
  type WindowGetBoundsResult,
  type WindowSetBoundsResult,
} from "../shared/window-edge-resize";
import { setApplicationMenuCommandChecked } from "./application-menu";
import {
  applyWindowBoundsFromEdgeDelta,
  beginLinuxWindowEdgeResize,
} from "./linux-window-resize";
import { ensureRendererKeyboardFocus } from "./renderer-keyboard-focus";
import { sendToLiveWebContents } from "./web-contents-send";

type WindowControlLogger = {
  info: (scope: string, message: string, meta?: Record<string, unknown>) => void;
};

const CROSS_PLATFORM_WINDOW_ACTIONS = new Set<WindowControlAction>([
  "always-on-top-toggle",
  "fullscreen-toggle",
  "get-state",
  "steal-focus",
]);

function sendMaximizedState(webContents: WebContents, maximized: boolean): void {
  const event: WindowMaximizedStateEvent = {
    type: "shell.window.maximized",
    maximized,
  };
  sendToLiveWebContents(webContents, WINDOW_MAXIMIZED_CHANNEL, event);
}

function sendAlwaysOnTopState(
  webContents: WebContents,
  alwaysOnTop: boolean,
): void {
  const event: WindowAlwaysOnTopStateEvent = {
    type: "shell.window.always-on-top",
    alwaysOnTop,
  };
  sendToLiveWebContents(webContents, WINDOW_ALWAYS_ON_TOP_CHANNEL, event);
}

function applyWindowControl(
  window: BrowserWindow,
  action: WindowControlAction,
  visibleWindowCount: number,
): WindowControlResult {
  if (window.isDestroyed()) {
    return { ok: false, code: "no_window" };
  }
  switch (action) {
    case "minimize":
      window.minimize();
      break;
    case "maximize-toggle":
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
      break;
    case "fullscreen-toggle":
      window.setFullScreen(!window.isFullScreen());
      break;
    case "always-on-top-toggle": {
      const nextAlwaysOnTop = !window.isAlwaysOnTop();
      window.setAlwaysOnTop(nextAlwaysOnTop);
      const alwaysOnTop = window.isAlwaysOnTop();
      sendAlwaysOnTopState(window.webContents, alwaysOnTop);
      setApplicationMenuCommandChecked("window.toggle-always-on-top", alwaysOnTop);
      return {
        ok: true,
        maximized: window.isMaximized(),
        alwaysOnTop,
      };
    }
    case "steal-focus":
      // Do not blur/reattach here: the renderer may call this while Main is
      // already cycling activation after a native dialog.
      ensureRendererKeyboardFocus(window, {
        reason: "window-control.steal-focus",
      });
      break;
    case "close":
      // Do not read isMaximized() after close — the window may already be destroyed.
      // When window-coordinator attaches a "close" listener, window.close() runs
      // the unsaved-draft guard first and then applies shouldHideWindowOnClose
      // (hiding to tray only when visibleWindowCount <= 1 on win32). If no
      // "close" listener is attached, apply shouldHideWindowOnClose directly.
      if (
        shouldHideWindowOnClose(process.platform, visibleWindowCount) &&
        window.listenerCount("close") === 0
      ) {
        window.hide();
      } else {
        window.close();
      }
      return { ok: true, maximized: false };
    case "get-state":
      return {
        ok: true,
        maximized: window.isMaximized(),
        alwaysOnTop: window.isAlwaysOnTop(),
      };
  }
  if (window.isDestroyed()) {
    return { ok: true, maximized: false };
  }
  return {
    ok: true,
    maximized: window.isMaximized(),
    alwaysOnTop: window.isAlwaysOnTop(),
  };
}

/**
 * Register frameless Windows/Linux caption IPC, cross-platform always-on-top /
 * fullscreen controls, and window state synchronization across all workspace windows.
 */
export function registerWindowControls(options: {
  getMainWindow: () => BrowserWindow | undefined;
  isAuthorizedSender?: (sender: WebContents) => boolean;
  getVisibleWindowCount?: () => number;
  logger?: WindowControlLogger;
}): void {
  const { getMainWindow, isAuthorizedSender, getVisibleWindowCount, logger } = options;

  const isAuthorized = (sender: WebContents): boolean => {
    if (isAuthorizedSender) {
      return isAuthorizedSender(sender);
    }
    const mainWindow = getMainWindow();
    return Boolean(
      mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents,
    );
  };

  ipcMain.handle(
    WINDOW_CONTROL_CHANNEL,
    (event, input: unknown): WindowControlResult => {
      if (!isAuthorized(event.sender)) {
        logger?.info("ipc.window-control", "Rejected window-control request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const parsed = parseWindowControlRequest(input);
      if (!parsed) {
        logger?.info("ipc.window-control", "Rejected window-control request.", {
          code: "malformed_request",
        });
        return { ok: false, code: "malformed_request" };
      }
      if (
        !CROSS_PLATFORM_WINDOW_ACTIONS.has(parsed.action) &&
        !shouldUseFramelessTitleBar(process.platform)
      ) {
        logger?.info("ipc.window-control", "Rejected window-control request.", {
          code: "unsupported_platform",
          action: parsed.action,
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const window = BrowserWindow.fromWebContents(event.sender) ?? getMainWindow();
      if (!window || window.isDestroyed()) {
        logger?.info("ipc.window-control", "Rejected window-control request.", {
          code: "no_window",
        });
        return { ok: false, code: "no_window" };
      }
      const visibleCount = getVisibleWindowCount ? getVisibleWindowCount() : 1;
      return applyWindowControl(window, parsed.action, visibleCount);
    },
  );

  ipcMain.handle(
    WINDOW_EDGE_RESIZE_CHANNEL,
    (event, input: unknown): WindowEdgeResizeResult => {
      if (process.platform !== "linux") {
        return { ok: false, code: "unsupported_platform" };
      }
      if (!isAuthorized(event.sender)) {
        return { ok: false, code: "no_window" };
      }
      const parsed = parseWindowEdgeResizeRequest(input);
      if (!parsed) return { ok: false, code: "malformed_request" };
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed()) {
        return { ok: false, code: "no_window" };
      }
      if (window.isMaximized() || window.isFullScreen()) {
        return { ok: false, code: "maximized" };
      }
      // Prefer renderer setBounds (pointer capture). Native _NET_WM_MOVERESIZE
      // is attempted only when SERPENT_LINUX_NATIVE_RESIZE=1 — Electron's
      // button grab frequently prevents the WM from taking over.
      if (process.env.SERPENT_LINUX_NATIVE_RESIZE === "1") {
        const point = screen.getCursorScreenPoint();
        const native = beginLinuxWindowEdgeResize(window, parsed.edge, point);
        if (native) return { ok: true, mode: "native" };
      }
      return { ok: true, mode: "fallback" };
    },
  );

  ipcMain.handle(
    WINDOW_GET_BOUNDS_CHANNEL,
    (event): WindowGetBoundsResult => {
      if (process.platform !== "linux") {
        return { ok: false, code: "unsupported_platform" };
      }
      if (!isAuthorized(event.sender)) {
        return { ok: false, code: "no_window" };
      }
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed()) {
        return { ok: false, code: "no_window" };
      }
      return { ok: true, bounds: window.getBounds() };
    },
  );

  ipcMain.handle(
    WINDOW_SET_BOUNDS_CHANNEL,
    (event, input: unknown): WindowSetBoundsResult => {
      if (process.platform !== "linux") {
        return { ok: false, code: "unsupported_platform" };
      }
      if (!isAuthorized(event.sender)) {
        return { ok: false, code: "no_window" };
      }
      const parsed = parseWindowSetBoundsRequest(input);
      if (!parsed) return { ok: false, code: "malformed_request" };
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed()) {
        return { ok: false, code: "no_window" };
      }
      return applyWindowBoundsFromEdgeDelta({
        window,
        edge: parsed.edge,
        startBounds: parsed.startBounds,
        dx: parsed.dx,
        dy: parsed.dy,
      });
    },
  );
}

/** Attach maximize/unmaximize and always-on-top push events for shell chrome sync. */
export function bindWindowStateEvents(window: BrowserWindow): void {
  const pushMaximized = (): void => {
    if (window.isDestroyed()) return;
    sendMaximizedState(window.webContents, window.isMaximized());
  };
  const pushAlwaysOnTop = (_event?: unknown, isAlwaysOnTop?: boolean): void => {
    if (window.isDestroyed()) return;
    const alwaysOnTop =
      typeof isAlwaysOnTop === "boolean" ? isAlwaysOnTop : window.isAlwaysOnTop();
    sendAlwaysOnTopState(window.webContents, alwaysOnTop);
    if (window.isFocused()) {
      setApplicationMenuCommandChecked("window.toggle-always-on-top", alwaysOnTop);
    }
  };
  window.on("maximize", pushMaximized);
  window.on("unmaximize", pushMaximized);
  window.on("always-on-top-changed", pushAlwaysOnTop);
}

export const bindWindowMaximizedEvents = bindWindowStateEvents;
