import { useCallback, type MutableRefObject } from "react";

import type { AssetSummary, CollectionSummary } from "../shared/asset-types";
import type { SerpentLibraryApi } from "../shared/library-api";
import type { ProcessAssetDragBroadcast } from "../shared/multi-window";
import type { RendererLibrarySummary } from "../shared/protocol/responses";
import {
  resolveCollectionDrop,
  resolveFolderDrop,
  resolveNewCollectionMembers,
  resolveTrashDrop,
  type DragAssetFact,
  type DragDropMode,
} from "./asset-drag-drop";
import { LibraryOperationError, toMessage } from "./error-utils";
import { useLocale, useT } from "./i18n";

export interface AssetDropExecutionContext {
  readonly factsOverride?: readonly DragAssetFact[];
  readonly sourceFolderIdOverride?: string | null;
  readonly isCrossWindow?: boolean;
}

export type UseAssetDragDropHandlersParams = {
  api: SerpentLibraryApi | null;
  library: RendererLibrarySummary | null;
  assets: AssetSummary[];
  assetScope: string;
  processAssetDragStateRef?: MutableRefObject<ProcessAssetDragBroadcast | null>;
  onAssetDropHandled?: () => void;
  setNotice: (message: string, historyEntryId?: string) => void;
  setError: (message: string | null) => void;
  setUiState: (state: "loading" | "importing" | "ready") => void;
  clearAssetSelection: () => void;
  trashManagedAssets: (assetIds: string[]) => Promise<string | undefined>;
  reloadCurrentContentRef: MutableRefObject<(options?: { navigationPriority?: "mutation" }) => Promise<void>>;
  setCollections: (collections: CollectionSummary[]) => void;
  applyLocalMoveOut?: (
    targetFolderId: string | null,
    movedAssetIds: string[],
    movedCount: number,
    conflictStrategy?: "keep-both" | "replace" | "skip",
  ) => boolean;
};

/**
 * Internal & cross-window canvas/sidebar DnD executors (Serpent-uye).
 * Pure drop decisions stay in `asset-drag-drop.ts`; this hook resolves asset
 * facts across local browse items, shared process drag broadcasts, and direct
 * library lookup fallback (for native OS drops or paged-out cross-window items).
 */
export function useAssetDragDropHandlers({
  api,
  library,
  assets,
  assetScope,
  processAssetDragStateRef,
  onAssetDropHandled,
  setNotice,
  setError,
  setUiState,
  clearAssetSelection,
  trashManagedAssets,
  reloadCurrentContentRef,
  setCollections,
  applyLocalMoveOut,
}: UseAssetDragDropHandlersParams) {
  const t = useT();
  const { locale } = useLocale();

  const resolveDragAssetFacts = useCallback(
    async (
      assetIds: readonly string[],
      factsOverride?: readonly DragAssetFact[],
      snapshotBroadcast?: ProcessAssetDragBroadcast | null,
    ): Promise<DragAssetFact[]> => {
      const overrideById = new Map(
        (factsOverride ?? []).map((fact) => [fact.assetId, fact]),
      );
      const localById = new Map(
        assets.map((item) => [
          item.assetId,
          {
            assetId: item.assetId,
            locationKind: item.locationKind,
            availability: item.availability,
            deletedAt: item.deletedAt,
          } satisfies DragAssetFact,
        ]),
      );
      const broadcastById = new Map(
        (snapshotBroadcast?.assets ?? []).map((fact) => [fact.assetId, fact]),
      );

      const missingIds: string[] = [];
      for (const assetId of assetIds) {
        if (
          !overrideById.has(assetId) &&
          !localById.has(assetId) &&
          !broadcastById.has(assetId)
        ) {
          missingIds.push(assetId);
        }
      }

      const fetchedById = new Map<string, DragAssetFact>();
      if (missingIds.length > 0 && api && library) {
        try {
          const fetched = await api.listAssets({
            libraryId: library.libraryId,
            recursive: true,
            showIgnored: true,
            assetIds: missingIds,
          });
          if (fetched.ok) {
            for (const item of fetched.value) {
              fetchedById.set(item.assetId, {
                assetId: item.assetId,
                locationKind: item.locationKind,
                availability: item.availability,
                deletedAt: item.deletedAt,
              });
            }
          }
        } catch {
          // Unresolved items remain failed-closed below.
        }
      }

      return assetIds.map((assetId) => {
        const resolved =
          overrideById.get(assetId) ??
          localById.get(assetId) ??
          broadcastById.get(assetId) ??
          fetchedById.get(assetId);
        return (
          resolved ?? {
            assetId,
            locationKind: "linked",
            availability: "missing",
            deletedAt: null,
          }
        );
      });
    },
    [api, assets, library],
  );

  const handleAssetsDroppedOnFolder = useCallback(
    (
      targetFolderId: string | null,
      assetIds: string[],
      mode: DragDropMode,
      context?: AssetDropExecutionContext,
    ) => {
      if (!api || !library) return;
      const snapshotBroadcast = processAssetDragStateRef?.current ?? null;
      onAssetDropHandled?.();

      const currentFolderId: string | null =
        context?.sourceFolderIdOverride !== undefined
          ? context.sourceFolderIdOverride
          : context?.isCrossWindow ||
              (snapshotBroadcast?.active &&
                snapshotBroadcast.sourceFolderId !== undefined)
            ? (snapshotBroadcast?.sourceFolderId ?? "__cross_window__")
            : assetScope === "root"
              ? null
              : assetScope;

      void (async () => {
        const resolvedFacts = await resolveDragAssetFacts(
          assetIds,
          context?.factsOverride,
          snapshotBroadcast,
        );
        const resolution = resolveFolderDrop({
          targetFolderId,
          currentFolderId,
          assets: resolvedFacts,
          mode,
        });
        if (resolution.kind === "reject") {
          if (resolution.reason === "same-folder") {
            return;
          }
          setNotice(t("toast.noMovableAssets"));
          return;
        }

        setUiState("loading");
        try {
          const factsById = new Map(
            resolvedFacts.map((fact) => [fact.assetId, fact]),
          );
          const managedIds = resolution.assetIds.filter(
            (assetId) => factsById.get(assetId)?.locationKind === "managed",
          );
          const linkedIds = resolution.assetIds.filter(
            (assetId) => factsById.get(assetId)?.locationKind === "linked",
          );
          let movedCount = 0;
          let copiedCount = 0;
          let skippedCount = 0;
          let historyEntryId: string | undefined;
          let movedAssetIds: string[] = [];

          if (managedIds.length > 0) {
            if (resolution.kind === "copy") {
              const result = await api.copyAssets({
                libraryId: library.libraryId,
                assetIds: managedIds,
                targetFolderId,
                conflictStrategy: "keep-both",
              });
              if (!result.ok) throw new LibraryOperationError(result.error);
              copiedCount += result.value.copiedCount;
              skippedCount += result.value.skippedCount;
              historyEntryId ??= result.value.historyEntryId;
            } else {
              const result = await api.moveAssets({
                libraryId: library.libraryId,
                assetIds: managedIds,
                targetFolderId,
                conflictStrategy: "keep-both",
              });
              if (!result.ok) throw new LibraryOperationError(result.error);
              movedCount += result.value.movedCount;
              skippedCount += result.value.skippedCount;
              historyEntryId ??= result.value.historyEntryId;
              movedAssetIds = result.value.assets.map((asset) => asset.assetId);
            }
          }
          if (linkedIds.length > 0) {
            const result = await api.copyAssets({
              libraryId: library.libraryId,
              assetIds: linkedIds,
              targetFolderId,
              conflictStrategy: "keep-both",
            });
            if (!result.ok) throw new LibraryOperationError(result.error);
            copiedCount += result.value.copiedCount;
            skippedCount += result.value.skippedCount;
            historyEntryId ??= result.value.historyEntryId;
          }

          const affectedCount = movedCount + copiedCount;
          const message =
            resolution.kind === "copy" || linkedIds.length > 0
              ? t("toast.copiedCount", { count: affectedCount })
              : t("toast.movedCount", { count: affectedCount });
          setNotice(
            message +
              (skippedCount
                ? t("toast.conflictSkippedSuffix", { count: skippedCount })
                : "") +
              (resolution.skippedCount
                ? t("toast.unavailableSkippedSuffix", {
                    count: resolution.skippedCount,
                  })
                : "") +
              t("common.sentenceEnd"),
            historyEntryId,
          );
          clearAssetSelection();
          const isCrossWindowDrop = Boolean(context?.isCrossWindow);
          const projectedLocally =
            !isCrossWindowDrop &&
            resolution.kind === "move" &&
            linkedIds.length === 0 &&
            movedAssetIds.length > 0 &&
            applyLocalMoveOut?.(
              targetFolderId,
              movedAssetIds,
              movedCount,
              "keep-both",
            ) === true;
          if (!projectedLocally) {
            await reloadCurrentContentRef.current({ navigationPriority: "mutation" });
          }
        } catch (caught) {
          setError(
            toMessage(
              caught,
              resolution.kind === "copy"
                ? t("toast.copyFailed")
                : t("toast.moveFailed"),
              locale,
            ),
          );
        } finally {
          setUiState("ready");
        }
      })();
    },
    [
      api,
      library,
      assetScope,
      processAssetDragStateRef,
      onAssetDropHandled,
      resolveDragAssetFacts,
      setNotice,
      setError,
      setUiState,
      applyLocalMoveOut,
      clearAssetSelection,
      reloadCurrentContentRef,
      locale,
      t,
    ],
  );

  const handleAssetsDroppedOnCollection = useCallback(
    (
      collectionId: string,
      assetIds: string[],
      mode: DragDropMode,
      context?: AssetDropExecutionContext,
    ) => {
      if (!api || !library) return;
      const snapshotBroadcast = processAssetDragStateRef?.current ?? null;
      onAssetDropHandled?.();

      void (async () => {
        const resolvedFacts = await resolveDragAssetFacts(
          assetIds,
          context?.factsOverride,
          snapshotBroadcast,
        );
        const resolution = resolveCollectionDrop({
          assets: resolvedFacts,
          mode,
        });
        if (resolution.kind === "reject") {
          setNotice(t("toast.noCollectionDropAssets"));
          return;
        }

        try {
          const memberships = await api.listAssetCollectionMemberships({
            libraryId: library.libraryId,
            assetIds: resolution.assetIds,
          });
          const newMemberIds = memberships.ok
            ? resolveNewCollectionMembers(
                resolution.assetIds,
                memberships.value,
                collectionId,
              )
            : resolution.assetIds;
          if (memberships.ok && newMemberIds.length === 0) return;

          const result = await api.addCollectionAssets({
            libraryId: library.libraryId,
            collectionId,
            assetIds: resolution.assetIds,
          });
          if (!result.ok) throw new LibraryOperationError(result.error);
          const collectionResult = await api.listCollections({
            libraryId: library.libraryId,
          });
          if (collectionResult.ok) setCollections(collectionResult.value);
          setNotice(
            t("toast.addedToCollectionCount", {
              count: newMemberIds.length,
            }) +
              (resolution.skippedCount
                ? t("toast.unavailableSkippedSuffix", {
                    count: resolution.skippedCount,
                  })
                : "") +
              t("common.sentenceEnd"),
            result.value.historyEntryId,
          );
        } catch (caught) {
          setError(toMessage(caught, t("toast.addToCollectionFailed"), locale));
        }
      })();
    },
    [
      api,
      library,
      processAssetDragStateRef,
      onAssetDropHandled,
      resolveDragAssetFacts,
      setNotice,
      setError,
      setCollections,
      locale,
      t,
    ],
  );

  const handleAssetsDroppedOnTrash = useCallback(
    (assetIds: string[], context?: AssetDropExecutionContext) => {
      if (!api || !library) return;
      const snapshotBroadcast = processAssetDragStateRef?.current ?? null;
      onAssetDropHandled?.();

      void (async () => {
        const resolvedFacts = await resolveDragAssetFacts(
          assetIds,
          context?.factsOverride,
          snapshotBroadcast,
        );
        const { assetIds: eligible, skippedCount } =
          resolveTrashDrop(resolvedFacts);
        if (eligible.length === 0) {
          setNotice(t("toast.noTrashableAssets"));
          return;
        }
        const historyEntryId = await trashManagedAssets(eligible);
        if (skippedCount > 0) {
          setNotice(
            t("toast.trashedWithSkipped", {
              count: eligible.length,
              skipped: skippedCount,
            }),
            historyEntryId,
          );
        }
      })();
    },
    [
      api,
      library,
      processAssetDragStateRef,
      onAssetDropHandled,
      resolveDragAssetFacts,
      trashManagedAssets,
      setNotice,
      t,
    ],
  );

  return {
    handleAssetsDroppedOnFolder,
    handleAssetsDroppedOnCollection,
    handleAssetsDroppedOnTrash,
  };
}
