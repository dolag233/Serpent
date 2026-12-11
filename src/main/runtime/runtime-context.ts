import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";

import type { AppLocale } from "../../shared/native-dialog-i18n";
import type { ImageSequenceImportOffer } from "../../shared/protocol/responses";
import type { AppLogger } from "../app-logger";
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

