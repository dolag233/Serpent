import { useCallback, useState } from "react";

import type { SmartCollectionSummary } from "../shared/asset-types";
import type { SerpentLibraryApi } from "../shared/library-api";
import type { RendererLibrarySummary } from "../shared/protocol/responses";
import { lookupMessage, useLocale, useT } from "./i18n";
import { catalogs } from "./i18n/catalogs";
import { PUBLIC_ERROR_MESSAGES_ZH, toMessage } from "./error-utils";
import {
  changeInlineSmartCollectionEditValue,
  failInlineSmartCollectionEdit,
  isSameInlineSmartCollectionEditSession,
  markInlineSmartCollectionEditSubmitting,
  resolveInlineSmartCollectionEditCommit,
  startInlineSmartCollectionCreate,
  startInlineSmartCollectionRename,
  type InlineSmartCollectionEditState,
} from "./inline-smart-collection-edit";

/** Empty draft query allowed at create time (Serpent-era). */
export const EMPTY_SMART_COLLECTION_QUERY_JSON = "{}";

/**
 * SMART-007 / Serpent-era: unified sidebar inline create & F2 rename.
 * Eliminates the redundant modal dialog interruption on smart collection
 * create/rename so smart collections match regular folders & collections.
 */

export interface UseInlineSmartCollectionEditParams {
  api: SerpentLibraryApi | null;
  library: RendererLibrarySummary | null;
  /** Snapshot of discovery state when the name is committed. */
  getQueryDefinition: () => {
    search?: { clauses?: readonly unknown[] } | null;
    filters?: readonly unknown[] | null;
    sort?: unknown;
  };
  setNotice: (message: string, historyEntryId?: string) => void;
  reloadSmartCollections: () => Promise<void>;
  /** Fired after a successful create. */
  onCreated?: (collection: SmartCollectionSummary) => void;
  /** Fired after a successful inline rename. */
  onRenamed?: (collection: SmartCollectionSummary) => void;
}

export interface UseInlineSmartCollectionEditResult {
  inlineSmartCollectionEdit: InlineSmartCollectionEditState | null;
  openInlineSmartCollectionCreate: () => void;
  openInlineSmartCollectionRename: (collectionId: string, currentName: string) => void;
  changeInlineSmartCollectionEdit: (value: string) => void;
  cancelInlineSmartCollectionEdit: () => void;
  commitInlineSmartCollectionEdit: () => Promise<void>;
}

export function useInlineSmartCollectionEdit({
  api,
  library,
  getQueryDefinition,
  setNotice,
  reloadSmartCollections,
  onCreated,
  onRenamed,
}: UseInlineSmartCollectionEditParams): UseInlineSmartCollectionEditResult {
  const t = useT();
  const { locale } = useLocale();
  const [inlineSmartCollectionEdit, setInlineSmartCollectionEdit] =
    useState<InlineSmartCollectionEditState | null>(null);

  const openInlineSmartCollectionCreate = useCallback(() => {
    setInlineSmartCollectionEdit(
      startInlineSmartCollectionCreate(t("smartEdit.newName")),
    );
  }, [t]);

  const openInlineSmartCollectionRename = useCallback(
    (collectionId: string, currentName: string) => {
      setInlineSmartCollectionEdit(
        startInlineSmartCollectionRename(collectionId, currentName),
      );
    },
    [],
  );

  const changeInlineSmartCollectionEdit = useCallback((value: string) => {
    setInlineSmartCollectionEdit((current) =>
      current ? changeInlineSmartCollectionEditValue(current, value) : current,
    );
  }, []);

  const cancelInlineSmartCollectionEdit = useCallback(() => {
    setInlineSmartCollectionEdit(null);
  }, []);

  const commitInlineSmartCollectionEdit = useCallback(async () => {
    const session = inlineSmartCollectionEdit;
    if (!session) return;
    const resolution = resolveInlineSmartCollectionEditCommit(session);
    if (resolution.action === "keep-editing") return;
    if (resolution.action === "cancel") {
      setInlineSmartCollectionEdit(null);
      return;
    }
    if (!api || !library) return;

    setInlineSmartCollectionEdit((current) =>
      current && isSameInlineSmartCollectionEditSession(current, session)
        ? markInlineSmartCollectionEditSubmitting(current)
        : current,
    );

    const settleFailure = (message: string) => {
      setInlineSmartCollectionEdit((current) =>
        current && isSameInlineSmartCollectionEditSession(current, session)
          ? failInlineSmartCollectionEdit(current, message)
          : current,
      );
    };

    if (session.kind === "rename") {
      try {
        const result = await api.updateSmartCollection({
          libraryId: library.libraryId,
          collectionId: session.collectionId,
          name: resolution.name,
        });
        if (!result.ok) {
          const codeMessage =
            lookupMessage(catalogs[locale], `error.code.${result.error.code}`) ??
            PUBLIC_ERROR_MESSAGES_ZH[result.error.code];
          settleFailure(
            codeMessage ??
              toMessage(result.error, t("toast.smartCollectionRenameFailed"), locale),
          );
          return;
        }
        setInlineSmartCollectionEdit((current) =>
          current && isSameInlineSmartCollectionEditSession(current, session)
            ? null
            : current,
        );
        setNotice(t("toast.smartCollectionRenamed"), result.value.historyEntryId);
        await reloadSmartCollections();
        onRenamed?.(result.value);
      } catch (caught) {
        settleFailure(toMessage(caught, t("toast.smartCollectionRenameFailed"), locale));
      }
      return;
    }

    const definition = getQueryDefinition();
    const hasSearch = (definition.search?.clauses?.length ?? 0) > 0;
    const hasFilters = (definition.filters?.length ?? 0) > 0;
    const queryDefinitionJson =
      hasSearch || hasFilters
        ? JSON.stringify(definition)
        : EMPTY_SMART_COLLECTION_QUERY_JSON;

    try {
      const result = await api.createSmartCollection({
        libraryId: library.libraryId,
        name: resolution.name,
        queryDefinitionJson,
      });
      if (!result.ok) {
        const codeMessage =
          lookupMessage(catalogs[locale], `error.code.${result.error.code}`) ??
          PUBLIC_ERROR_MESSAGES_ZH[result.error.code];
        settleFailure(
          codeMessage ??
            toMessage(result.error, t("smartEdit.createFailed"), locale),
        );
        return;
      }
      setInlineSmartCollectionEdit((current) =>
        current && isSameInlineSmartCollectionEditSession(current, session)
          ? null
          : current,
      );
      setNotice(t("toast.smartCollectionSaved"), result.value.historyEntryId);
      await reloadSmartCollections();
      onCreated?.(result.value);
    } catch (caught) {
      settleFailure(toMessage(caught, t("smartEdit.createFailed"), locale));
    }
  }, [
    api,
    getQueryDefinition,
    inlineSmartCollectionEdit,
    library,
    locale,
    onCreated,
    onRenamed,
    reloadSmartCollections,
    setNotice,
    t,
  ]);

  return {
    inlineSmartCollectionEdit,
    openInlineSmartCollectionCreate,
    openInlineSmartCollectionRename,
    changeInlineSmartCollectionEdit,
    cancelInlineSmartCollectionEdit,
    commitInlineSmartCollectionEdit,
  };
}
