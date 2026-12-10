import { lstatSync } from "node:fs";

import type { RendererRequest, WorkerCommand } from "../../shared/protocol/requests";
import type { RendererResult } from "../../shared/protocol/responses";
import {
  computeBatchRemapCandidates,
  isPathStrictlyInsideBase,
} from "../../shared/linked-folder-batch-relink";

function isExistingDirectoryOnDisk(candidatePath: string): boolean {
  try {
    const stat = lstatSync(candidatePath);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export type RelinkOwnedRequestRuntime = {
  cancelRelinkPreview: (libraryId: string, previewId: string) => void;
  selectRelinkBaseDirectory?: () => Promise<string | undefined>;
  isDirectoryOnDisk?: (candidatePath: string) => boolean;
};

/**
 * Main-owned relink-preview cancellation and batch linked-folder root-path
 * remapping preview.
 * Undefined means the request is not handled here.
 */
export async function tryHandleRelinkOwnedRequest(
  request: RendererRequest,
  runtime: RelinkOwnedRequestRuntime,
): Promise<RendererResult | undefined> {
  switch (request.type) {
    case "asset.relink-batch.cancel.request":
      runtime.cancelRelinkPreview(request.libraryId, request.previewId);
      return {
        ok: true,
        type: "asset.relink-batch.cancelled",
        previewId: request.previewId,
      } satisfies RendererResult;
    case "linked-folder.relink-batch.preview.request": {
      const newBaseDir = runtime.selectRelinkBaseDirectory
        ? await runtime.selectRelinkBaseDirectory()
        : undefined;
      if (!newBaseDir) {
        return {
          ok: true,
          type: "linked-folder.relink-batch.preview",
          cancelled: true,
          newBaseDir: null,
          items: [],
          matchedCount: 0,
          unmatchedCount: 0,
        } satisfies RendererResult;
      }
      const checkDir = runtime.isDirectoryOnDisk ?? isExistingDirectoryOnDisk;
      const candidates = computeBatchRemapCandidates(
        request.folders,
        request.oldPrefix,
        newBaseDir,
      );
      const items = candidates.map((candidate) => ({
        ...candidate,
        matched:
          isPathStrictlyInsideBase(newBaseDir, candidate.candidatePath) &&
          checkDir(candidate.candidatePath),
      }));
      const matchedCount = items.filter((item) => item.matched).length;
      return {
        ok: true,
        type: "linked-folder.relink-batch.preview",
        cancelled: false,
        newBaseDir,
        items,
        matchedCount,
        unmatchedCount: items.length - matchedCount,
      } satisfies RendererResult;
    }
    default:
      return undefined;
  }
}

/**
 * Remember a relink batch preview before Worker dispatch.
 */
export function maybeRememberRelinkPreview(
  request: RendererRequest,
  command: WorkerCommand,
  createPreview: (libraryId: string, newRootPath: string) => string,
): { libraryId: string; previewId: string } | undefined {
  if (
    (request.type === "asset.relink-batch.request" ||
      request.type === "asset.relink-batch.preview-at-root.request") &&
    command.type === "asset.relink-batch.preview"
  ) {
    return {
      libraryId: request.libraryId,
      previewId: createPreview(request.libraryId, command.newRootPath),
    };
  }
  return undefined;
}
