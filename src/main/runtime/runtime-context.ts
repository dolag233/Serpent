import { randomUUID } from "node:crypto";
import { BrowserWindow, type WebContents } from "electron";

import type { AppLocale } from "../../shared/native-dialog-i18n";
import type { ImageSequenceImportOffer } from "../../shared/protocol/responses";
import type { AppLogger } from "../app-logger";
import { sendToLiveWebContents } from "../web-contents-send";
import { WindowRouter } from "../window-router";
import type { WindowsTrayController } from "../windows-tray";
import type { LibraryWorkerClient } from "../worker-client";

export type StoredImageSequenceOffer = ImageSequenceImportOffer;

export interface PendingImageSequenceOfferEntry {
  offer: StoredImageSequenceOffer;
  expiresAt: number;
  nextSequenceIndex: number;
}

export type ActiveLibraryOpenCancellation = { cancelled: boolean };

/**
 * Shared mutable lifecycle container owned by the Composition Root (`src/main/index.ts`).
 *
 * Isolating cross-cutting runtime references behind an explicit state object
 * prevents module-level globals from creating circular imports between
 * repositories, protocol routers, window lifecycle, and host supervisors.
 */
export interface MainRuntimeContext {
  readonly mainProcessSessionId: string;
  readonly mainBundleDirectory: string;
  readonly devServerUrl: string | undefined;
  readonly viteRendererName: string;
  readonly windowRouter: WindowRouter<BrowserWindow>;
  mainWindow: BrowserWindow | undefined;
  appLocale: AppLocale;
  workerClient: LibraryWorkerClient | undefined;
  logger: AppLogger | undefined;
  appLogPath: string | undefined;
  windowsTray: WindowsTrayController | undefined;
  showMissingLinkedFiles: boolean;
  quitAfterShutdown: boolean;
  applicationQuitting: boolean;
  applicationShutdownPromise: Promise<void> | null;
  updateHandoff: boolean;
  startupComplete: boolean;
  pendingPluginDeviceStateRecoveryNotice: boolean;
}

export function createMainRuntimeContext(options: {
  mainBundleDirectory: string;
  devServerUrl: string | undefined;
  viteRendererName: string;
}): MainRuntimeContext {
  return {
    mainProcessSessionId: randomUUID(),
    mainBundleDirectory: options.mainBundleDirectory,
    devServerUrl: options.devServerUrl,
    viteRendererName: options.viteRendererName,
    windowRouter: new WindowRouter<BrowserWindow>(),
    mainWindow: undefined,
    appLocale: "en",
    workerClient: undefined,
    logger: undefined,
    appLogPath: undefined,
    windowsTray: undefined,
    showMissingLinkedFiles: true,
    quitAfterShutdown: false,
    applicationQuitting: false,
    applicationShutdownPromise: null,
    updateHandoff: false,
    startupComplete: false,
    pendingPluginDeviceStateRecoveryNotice: false,
  };
}

function liveWindow(
  window: BrowserWindow | null | undefined,
): BrowserWindow | undefined {
  return window && !window.isDestroyed() ? window : undefined;
}

export function isAuthorizedWindowSender(
  ctx: MainRuntimeContext,
  sender: WebContents,
): boolean {
  const routed = ctx.windowRouter.windowForSender(sender);
  if (routed && !routed.isDestroyed()) return true;
  return Boolean(
    ctx.mainWindow &&
      !ctx.mainWindow.isDestroyed() &&
      sender === ctx.mainWindow.webContents,
  );
}

export function resolveWindowForSender(
  ctx: MainRuntimeContext,
  sender: WebContents,
): BrowserWindow | undefined {
  return (
    liveWindow(ctx.windowRouter.windowForSender(sender)) ??
    liveWindow(
      typeof BrowserWindow?.fromWebContents === "function"
        ? BrowserWindow.fromWebContents(sender)
        : undefined,
    ) ??
    liveWindow(ctx.windowRouter.lastFocusedWindow()) ??
    liveWindow(ctx.mainWindow)
  );
}

export function getVisibleWorkspaceWindows(
  ctx: MainRuntimeContext,
): BrowserWindow[] {
  const e2eHiddenMode =
    process.env.SERPENT_E2E === "1" &&
    (process.env.SERPENT_E2E_HIDE_WINDOW === "1" ||
      process.env.SERPENT_E2E_RENDERING_MODE === "offscreen");
  const isConsideredVisible = (win: BrowserWindow): boolean => {
    if (win.isDestroyed()) return false;
    if ((win as BrowserWindow & { __serpentHiddenToTray?: boolean }).__serpentHiddenToTray) {
      return false;
    }
    return win.isVisible() || e2eHiddenMode;
  };
  const registered = ctx.windowRouter.windows();
  if (registered.length > 0) {
    return registered.filter(isConsideredVisible);
  }
  return ctx.mainWindow && isConsideredVisible(ctx.mainWindow)
    ? [ctx.mainWindow]
    : [];
}

export function broadcastToWorkspaceWindows(
  ctx: MainRuntimeContext,
  channel: string,
  payload: unknown,
): void {
  const registered = ctx.windowRouter.windows();
  if (registered.length > 0) {
    ctx.windowRouter.broadcast(channel, payload);
    return;
  }
  sendToLiveWebContents(ctx.mainWindow?.webContents, channel, payload);
}
