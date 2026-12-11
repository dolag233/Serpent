import { importSummaryMessage, shouldNotifyImportCompletion } from './import-summary';
import { useCallback, useRef } from "react";

import type { SerpentLibraryApi } from "../shared/library-api";
import type {
  ImportConflictPlan,
  ImportCompletion,
  ImportSourceFailurePlan,
  ImportSpaceShortagePlan,
  ImageSequenceImportOffer,
} from "../shared/protocol/responses";
import {
  isImageSequenceImportOffer,
  isImportConflictPlan,
  isImportSourceFailurePlan,
  isImportSpaceShortagePlan,
} from "../shared/import-outcome";
import { LibraryOperationError, toMessage, shouldSuppressClipboardPasteFeedback } from "./error-utils";
import { useT } from "./i18n";
import type { AppLocale } from "./i18n/types";

export type UseFolderOrganizeActionsParams = {
  api: SerpentLibraryApi | null;
  libraryId: string | null;
  locale: AppLocale;
  setNotice: (message: string, historyEntryId?: string, importUndoToken?: string) => void;
  setError: (message: string | null) => void;
  setUiState: (state: "ready" | "loading") => void;
  reloadCurrentContent: () => Promise<void>;
  /** Overlay session is the Worker paste command, not follow-up reveal. */
  runImportRpc?: <T>(work: () => Promise<T>) => Promise<T>;
  /**
   * When paste returns a conflict plan, hand it to the existing import UI.
   * Returns true if the caller will finish the import (conflicts dialog).
   */
  onPasteConflict?: (plan: ImportConflictPlan, targetFolderId?: string | null) => void;
  onPasteSourceFailure?: (plan: ImportSourceFailurePlan, targetFolderId?: string | null) => void;
  onPasteCompleted?: (completion: ImportCompletion, targetFolderId?: string | null) => void | Promise<void>;
  onPasteSpaceShortage?: (plan: ImportSpaceShortagePlan, targetFolderId?: string | null) => void;
  onPasteSequenceOffer?: (offer: ImageSequenceImportOffer, targetFolderId?: string | null) => void;
  getImportTargetName?: (targetFolderId: string | null | undefined) => string;
};

/**
 * Folder copy-aside actions: paste (OS clipboard import), clone, move confirm
 * helpers used by REQ-MENU-005 / Serpent-vgp. OS copy itself lives in
 * use-shell-file-actions (Main clipboard write).
 */
export function useFolderOrganizeActions({
  api,
  libraryId,
  locale,
  setNotice,
  setError,
  setUiState,
  reloadCurrentContent,
  runImportRpc,
  onPasteConflict,
  onPasteSourceFailure,
  onPasteCompleted,
  onPasteSpaceShortage,
  onPasteSequenceOffer,
  getImportTargetName,
}: UseFolderOrganizeActionsParams) {
  const t = useT();
  const pasteInFlight = useRef(false);

  const pasteIntoFolder = useCallback(
    async (folderId: string | null) => {
      if (!api || !libraryId || pasteInFlight.current) return;
      pasteInFlight.current = true;
      try {
        const run = runImportRpc ?? (async (work) => work());
        const result = await run(() => api.pasteIntoFolder({
          libraryId,
          folderId,
        }));
        if (!result.ok) throw new LibraryOperationError(result.error);
        if (isImageSequenceImportOffer(result.value)) {
          onPasteSequenceOffer?.(result.value, folderId);
          return;
        }
        if (isImportSourceFailurePlan(result.value)) {
          onPasteSourceFailure?.(result.value, folderId);
          return;
        }
        if (isImportConflictPlan(result.value)) {
          onPasteConflict?.(result.value, folderId);
          return;
        }
        if (isImportSpaceShortagePlan(result.value)) {
          onPasteSpaceShortage?.(result.value, folderId);
          return;
        }
        if (result.value.pasteAction === 'noop') return;
        if (onPasteCompleted) {
          await onPasteCompleted(result.value, folderId);
        } else {
          await reloadCurrentContent();
        }
        if (shouldNotifyImportCompletion(result.value)) {
          setNotice(
            importSummaryMessage(result.value, locale, getImportTargetName?.(folderId)),
            undefined,
            result.value.undoToken,
          );
        }
      } catch (caught) {
        if (shouldSuppressClipboardPasteFeedback(caught)) return;
        setError(toMessage(caught, t("toast.folderPasteFailed"), locale));
      } finally {
        pasteInFlight.current = false;
      }
    },
    [
      api,
      libraryId,
      locale,
      onPasteCompleted,
      onPasteSpaceShortage,
      getImportTargetName,
      onPasteConflict,
      onPasteSourceFailure,
      onPasteSequenceOffer,
      reloadCurrentContent,
      runImportRpc,
      setError,
      setNotice,
      t,
    ],
  );

  const cloneFolder = useCallback(
    async (folderId: string) => {
      if (!api || !libraryId) return;
      setUiState("loading");
      try {
        const result = await api.cloneFolder({ libraryId, folderId });
        if (!result.ok) throw new LibraryOperationError(result.error);
        setNotice(
          t("toast.folderCloneDone", { name: result.value.folder.name }),
        );
        await reloadCurrentContent();
      } catch (caught) {
        setError(toMessage(caught, t("toast.folderCloneFailed"), locale));
      } finally {
        setUiState("ready");
      }
    },
    [
      api,
      libraryId,
      locale,
      reloadCurrentContent,
      setError,
      setNotice,
      setUiState,
      t,
    ],
  );

  const confirmMoveFolders = useCallback(
    async (input: {
      folderIds: string[];
      targetParentFolderId: string | null;
      conflictStrategy: "keep-both" | "skip";
    }) => {
      if (!api || !libraryId) return;
      if (input.folderIds.length === 0) {
        setNotice(t("toast.folderMoveNothing"));
        return;
      }
      setUiState("loading");
      try {
        const result = await api.moveFolders({
          libraryId,
          folderIds: input.folderIds,
          targetParentFolderId: input.targetParentFolderId,
          conflictStrategy: input.conflictStrategy,
        });
        if (!result.ok) throw new LibraryOperationError(result.error);
        if (result.value.skippedCount > 0) {
          setNotice(
            t("toast.folderMoveSkipped", {
              moved: result.value.movedCount,
              skipped: result.value.skippedCount,
            }),
            result.value.historyEntryId,
          );
        } else {
          setNotice(
            t("toast.folderMoveDone", { count: result.value.movedCount }),
            result.value.historyEntryId,
          );
        }
        await reloadCurrentContent();
      } catch (caught) {
        setError(toMessage(caught, t("toast.folderMoveFailed"), locale));
      } finally {
        setUiState("ready");
      }
    },
    [
      api,
      libraryId,
      locale,
      reloadCurrentContent,
      setError,
      setNotice,
      setUiState,
      t,
    ],
  );

  return { pasteIntoFolder, cloneFolder, confirmMoveFolders };
}
