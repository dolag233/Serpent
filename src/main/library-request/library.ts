import path from "node:path";

import type { RendererRequest, WorkerCommand } from "../../shared/protocol/requests";
import type { RendererResult } from "../../shared/protocol/responses";
import { createPublicError } from "../../shared/protocol/errors";
import type { RecentLibraryEntry } from "../../shared/recent-libraries";
import type { LibraryCommandBuildOutcome } from "./command-outcome";
import { chooseLibraryCreateLocation } from "../library-create-location";
import {
  annotateRecentLibraryAvailability,
  isSerpentLibraryAvailableOnDisk,
  relinkRecentLibrary as defaultRelinkRecentLibrary,
} from "../recent-libraries";

/**
 * Recent entries are opaque stored paths. `path.isAbsolute` follows the host
 * platform, so a Windows library path recorded in the recent store is rejected
 * on macOS/Linux before the store comparison can succeed.
 */
function isStoredLibraryPathAbsolute(libraryPath: string): boolean {
  return path.win32.isAbsolute(libraryPath) || path.posix.isAbsolute(libraryPath);
}

export type LibraryOwnedRequestRuntime = {
  getActiveLibraryOpenCancellation: () => { cancelled: boolean } | undefined;
  logInfo: (scope: string, message: string) => void;
  logError: (scope: string, error: unknown) => void;
  selectDirectory: (dialogId: "openLibrary" | "createLibrary") => Promise<string | undefined>;
  recentLibraryPath: () => string;
  readRecentLibraryEntries: (
    filePath: string,
    onError?: (error: unknown) => void,
  ) => RecentLibraryEntry[];
  removeRecentLibrary: (
    filePath: string,
    libraryPath: string,
    onError?: (error: unknown) => void,
  ) => void;
  relinkRecentLibrary?: (
    filePath: string,
    oldPath: string,
    newPath: string,
    options?: { name?: string; onError?: (error: unknown) => void },
  ) => RecentLibraryEntry[];
  isLibraryAvailableOnDisk?: (libraryPath: string) => boolean;
  refreshApplicationMenuRecentLibraries: () => void;
  cleanupExternalSource: (sourceRootPath: string | undefined) => Promise<void>;
  getPendingEagleOpenSourcePath: () => string | undefined;
  setPendingEagleOpenSourcePath: (value: string | undefined) => void;
  getPendingBillfishOpenSourcePath: () => string | undefined;
  setPendingBillfishOpenSourcePath: (value: string | undefined) => void;
};

/**
 * Main-owned library requests that return before Worker dispatch.
 * Undefined means the request is not handled here.
 */
export async function tryHandleLibraryOwnedRequest(
  request: RendererRequest,
  runtime: LibraryOwnedRequestRuntime,
): Promise<RendererResult | undefined> {
  switch (request.type) {
    case "library.open-cancel.request": {
      const cancellation = runtime.getActiveLibraryOpenCancellation();
      if (cancellation) {
        cancellation.cancelled = true;
        runtime.logInfo(
          "library.open.cancel-requested",
          "Library opening cancellation requested.",
        );
      }
      return {
        ok: true,
        type: "library.open-cancelled",
      } satisfies RendererResult;
    }
    case "library.choose-path.request": {
      // Dialog only. The renderer starts its loading UI/timer only after this
      // resolves, so the progress overlay never covers the native picker.
      const chosenPath = await runtime.selectDirectory("openLibrary");
      return {
        ok: true,
        type: "library.choose-path",
        path: chosenPath ?? null,
      } satisfies RendererResult;
    }
    case "library.choose-create-location.request": {
      const selectionToken = await chooseLibraryCreateLocation(
        () => runtime.selectDirectory("createLibrary"),
      );
      return {
        ok: true,
        type: "library.create-location-chosen",
        selectionToken,
      } satisfies RendererResult;
    }
    case "library.list-recent.request": {
      const entries = runtime.readRecentLibraryEntries(runtime.recentLibraryPath(), (error) => {
        runtime.logError("recent-library.read", error);
      });
      const isAvailable = runtime.isLibraryAvailableOnDisk ?? isSerpentLibraryAvailableOnDisk;
      return {
        ok: true,
        type: "library.recent-list",
        libraries: annotateRecentLibraryAvailability(entries, isAvailable),
      } satisfies RendererResult;
    }
    case "library.forget-recent.request": {
      if (!path.isAbsolute(request.libraryPath)) {
        return {
          ok: false,
          error: createPublicError("LIBRARY_NOT_FOUND"),
        } satisfies RendererResult;
      }
      runtime.removeRecentLibrary(runtime.recentLibraryPath(), request.libraryPath, (error) => {
        runtime.logError("recent-library.forget", error);
      });
      runtime.refreshApplicationMenuRecentLibraries();
      return {
        ok: true,
        type: "library.forgotten",
        libraryPath: request.libraryPath,
      } satisfies RendererResult;
    }
    case "library.relink-recent.request": {
      const isAvailable = runtime.isLibraryAvailableOnDisk ?? isSerpentLibraryAvailableOnDisk;
      const recentEntries = runtime.readRecentLibraryEntries(
        runtime.recentLibraryPath(),
        (error) => {
          runtime.logError("recent-library.read", error);
        },
      );
      if (
        !isStoredLibraryPathAbsolute(request.libraryPath) ||
        !recentEntries.some((entry) => entry.path === request.libraryPath)
      ) {
        return {
          ok: false,
          error: createPublicError("LIBRARY_NOT_FOUND"),
        } satisfies RendererResult;
      }
      const chosenPath = await runtime.selectDirectory("openLibrary");
      if (!chosenPath) {
        return {
          ok: true,
          type: "library.recent-relinked",
          cancelled: true,
          oldPath: request.libraryPath,
          newPath: null,
          libraries: annotateRecentLibraryAvailability(recentEntries, isAvailable),
        } satisfies RendererResult;
      }
      if (!isAvailable(chosenPath)) {
        return {
          ok: false,
          error: createPublicError("LIBRARY_NOT_FOUND"),
        } satisfies RendererResult;
      }
      const relinkFn = runtime.relinkRecentLibrary ?? defaultRelinkRecentLibrary;
      const updated = relinkFn(
        runtime.recentLibraryPath(),
        request.libraryPath,
        chosenPath,
        {
          onError: (error) => {
            runtime.logError("recent-library.relink", error);
          },
        },
      );
      runtime.refreshApplicationMenuRecentLibraries();
      return {
        ok: true,
        type: "library.recent-relinked",
        cancelled: false,
        oldPath: request.libraryPath,
        newPath: chosenPath,
        libraries: annotateRecentLibraryAvailability(updated, isAvailable),
      } satisfies RendererResult;
    }
    case "library.inspect-eagle.cancel.request":
      await runtime.cleanupExternalSource(runtime.getPendingEagleOpenSourcePath());
      runtime.setPendingEagleOpenSourcePath(undefined);
      return {
        ok: true,
        type: "library.eagle-inspect-cancelled",
      } satisfies RendererResult;
    case "library.inspect-billfish.cancel.request":
      await runtime.cleanupExternalSource(runtime.getPendingBillfishOpenSourcePath());
      runtime.setPendingBillfishOpenSourcePath(undefined);
      return {
        ok: true,
        type: "library.billfish-inspect-cancelled",
      } satisfies RendererResult;
    default:
      return undefined;
  }
}

/**
 * Recent-library reopen that either returns a Worker open command or a
 * LIBRARY_NOT_FOUND result. Undefined means the request is not handled here.
 */
export function tryBuildOpenRecentCommand(
  request: RendererRequest,
  runtime: LibraryOwnedRequestRuntime,
): LibraryCommandBuildOutcome | undefined {
  if (request.type !== "library.open-recent.request") return undefined;
  // The renderer may only reopen a library that Main itself recorded in the
  // recent libraries store — never an arbitrary path. This keeps the same
  // open-by-path pipeline the restart restore uses.
  const recentEntries = runtime.readRecentLibraryEntries(
    runtime.recentLibraryPath(),
    (error) => {
      runtime.logError("recent-library.read", error);
    },
  );
  if (
    !isStoredLibraryPathAbsolute(request.libraryPath) ||
    !recentEntries.some((entry) => entry.path === request.libraryPath)
  ) {
    return {
      kind: "result",
      result: {
        ok: false,
        error: createPublicError("LIBRARY_NOT_FOUND"),
      } satisfies RendererResult,
    };
  }
  return {
    kind: "command",
    command: {
      type: "library.open",
      selectedLibraryPath: request.libraryPath,
    } satisfies WorkerCommand,
  };
}
