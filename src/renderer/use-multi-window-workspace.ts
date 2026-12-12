import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MutableRefObject,
} from "react";

import type {
  CollectionSummary,
  LinkedFolderSummary,
  ManagedFolderSummary,
} from "../shared/asset-types";
import type { SerpentShellApi } from "../shared/external-url";
import {
  formatWorkspaceWindowTitle,
  isCompactOrPinnedReferenceWindow,
  type CrossWindowTabDragUpdate,
  type ProcessAssetDragBroadcast,
  type TransferredViewerSnapshot,
  type TransferredWorkspaceNavEntry,
  type TransferredWorkspaceTabPayload,
  type WindowBootstrapState,
  type WindowLayoutSnapshot,
} from "../shared/multi-window";
import type { RendererLibrarySummary } from "../shared/protocol/responses";
import {
  supportsManagedAssetDrag,
  type DragAssetFact,
  type DragDropMode,
} from "./asset-drag-drop";
import { isMacPlatform } from "./commands/command-types";
import type { AssetDropActionBadgeState } from "./CrossWindowAssetDragOverlay";
import {
  evaluateCanvasAssetDrop,
  resolveActiveAssetDragFacts,
  resolveCrossWindowAssetDropMode,
  resolveFolderDisplayName,
} from "./cross-window-asset-dnd";
import { externalImportPayload } from "./external-import-transfer";
import type { AppLocale, TranslateFn } from "./i18n";
import { listenForShortcutInputs, matchesRuntimeShortcut } from "./shortcut-runtime";
import type { AssetDropExecutionContext } from "./use-asset-drag-drop-handlers";
import { hasActiveModalDialog } from "./use-dialog-focus-trap";
import { resolveCurrentWindowSessionId } from "./workspace-tabs-session";
import type {
  CrossWindowTabDropGesture,
  IncomingCrossWindowTabHover,
} from "./WorkspaceTabs";
import type { WorkspaceNavLocation } from "./workspace-nav-history";
import type { WorkspaceTabSession } from "./workspace-tabs";
import type { ShortcutPlatform } from "../shared/shortcut-catalog";

export interface UseMultiWindowWorkspaceOptions {
  readonly shellApi: SerpentShellApi | undefined;
  readonly library: RendererLibrarySummary | null;
  readonly browserSessionReady: boolean;
  readonly setLibraryLoading?: (next: { name: string } | null) => void;
  readonly isPrimaryWindowRef?: MutableRefObject<boolean>;
  readonly processAssetDragStateRef?: MutableRefObject<ProcessAssetDragBroadcast | null>;
  readonly locale: AppLocale;
  readonly t: TranslateFn;
  readonly shortcutPlatform: ShortcutPlatform;
  readonly editableTextFocused: boolean;
  // Layout snapshot & setters
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly navPanelWidth: number;
  readonly inspectorPanelWidth: number;
  readonly assetCardSize: number;
  readonly setLeftOpen: (next: boolean) => void;
  readonly setRightOpen: (next: boolean) => void;
  readonly applyInitialPanelWidths?: (widths: {
    navWidth?: number;
    inspectorWidth?: number;
  }) => void;
  readonly applyInitialCardSize?: (cardSize: number) => void;
  // Tabs & navigation
  readonly activeTabId: string;
  readonly activeTabTitle: string | null;
  readonly tabCount: number;
  readonly extractTransferableTab: (
    tabId: string,
  ) => {
    tab: WorkspaceTabSession;
    navEntries: TransferredWorkspaceNavEntry[];
  } | null;
  readonly detachTabForTransfer: (tabId: string) => Promise<void>;
  readonly insertTransferredTab: (
    payload: TransferredWorkspaceTabPayload,
    insertIndex?: number,
  ) => Promise<void>;
  readonly replaceInitialTransferredTab: (
    payload: TransferredWorkspaceTabPayload,
  ) => Promise<void>;
  readonly navigateToInitialLocation: (
    location: WorkspaceNavLocation,
  ) => Promise<void>;
  readonly captureActiveViewerSnapshot: () => TransferredViewerSnapshot | null;
  // Dirty draft state
  readonly dirtyDraftLabels: readonly string[];
  // Current browse scope for cross-window asset drop evaluation
  readonly assetScope: string;
  readonly showTrash: boolean;
  readonly showTagManagement: boolean;
  readonly showPluginSidebarView: boolean;
  readonly activeCollectionId: string | null;
  readonly activeSmartCollectionId: string | null;
  readonly activeTagId: string | null;
  readonly findSimilarActive: boolean;
  readonly previewOpen: boolean;
  readonly folders: readonly ManagedFolderSummary[];
  readonly linkedFolders: readonly LinkedFolderSummary[];
  readonly collections: readonly CollectionSummary[];
  // Asset drop executors & native OS file verification fallback
  readonly onMoveOrCopyAssetsToFolder: (
    folderId: string | null,
    assetIds: string[],
    mode: DragDropMode,
    context?: AssetDropExecutionContext,
  ) => void;
  readonly onAddAssetsToCollection: (
    collectionId: string,
    assetIds: string[],
    mode: DragDropMode,
    context?: AssetDropExecutionContext,
  ) => void;
  readonly onMoveAssetsToTrash: (
    assetIds: string[],
    context?: AssetDropExecutionContext,
  ) => void;
  readonly onResolveManagedAssetDrop?: (files: File[]) => Promise<string[]>;
  readonly onFallbackExternalFilesDrop?: (
    files: File[],
    targetFolderId: string | undefined,
    collectionId: string | undefined,
    transferPayload: ReturnType<typeof externalImportPayload>,
  ) => void;
}

export function useMultiWindowWorkspace(options: UseMultiWindowWorkspaceOptions) {
  const {
    shellApi,
    library,
    browserSessionReady,
    setLibraryLoading,
    isPrimaryWindowRef,
    processAssetDragStateRef,
    locale,
    t,
    shortcutPlatform,
    editableTextFocused,
    leftOpen,
    rightOpen,
    navPanelWidth,
    inspectorPanelWidth,
    assetCardSize,
    setLeftOpen,
    setRightOpen,
    applyInitialPanelWidths,
    applyInitialCardSize,
    activeTabId,
    activeTabTitle,
    tabCount,
    extractTransferableTab,
    detachTabForTransfer,
    insertTransferredTab,
    replaceInitialTransferredTab,
    navigateToInitialLocation,
    captureActiveViewerSnapshot,
    dirtyDraftLabels,
    assetScope,
    showTrash,
    showTagManagement,
    showPluginSidebarView,
    activeCollectionId,
    activeSmartCollectionId,
    activeTagId,
    findSimilarActive,
    previewOpen,
    folders,
    linkedFolders,
    collections,
    onMoveOrCopyAssetsToFolder,
    onAddAssetsToCollection,
    onMoveAssetsToTrash,
    onResolveManagedAssetDrop,
    onFallbackExternalFilesDrop,
  } = options;

  const isMac = useMemo(
    () =>
      typeof navigator !== "undefined"
        ? isMacPlatform(navigator.userAgent)
        : shortcutPlatform === "mac",
    [shortcutPlatform],
  );

  const [windowSessionId, setWindowSessionId] = useState<string>(() =>
    resolveCurrentWindowSessionId(),
  );
  const [windowBootstrap, setWindowBootstrap] =
    useState<WindowBootstrapState | null>(null);
  const [isPrimaryWindow, setIsPrimaryWindow] = useState<boolean>(
    () => resolveCurrentWindowSessionId() === "primary",
  );
  const [windowCount, setWindowCount] = useState<number>(1);
  const [windowAlwaysOnTop, setWindowAlwaysOnTop] = useState(false);
  const [windowInnerWidth, setWindowInnerWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [incomingTabDragHover, setIncomingTabDragHover] =
    useState<IncomingCrossWindowTabHover | null>(null);
  const [pendingViewerSnapshot, setPendingViewerSnapshot] =
    useState<TransferredViewerSnapshot | null>(null);
  const [processAssetDragState, setProcessAssetDragState] =
    useState<ProcessAssetDragBroadcast | null>(null);
  const [canvasDropHighlight, setCanvasDropHighlight] = useState<
    "allowed" | "forbidden" | null
  >(null);
  const [dropActionBadge, setDropActionBadge] =
    useState<AssetDropActionBadgeState | null>(null);
  const [unsavedWindowClosePromptOpen, setUnsavedWindowClosePromptOpen] =
    useState(false);

  const dropIndexResolverRef = useRef<((clientX: number) => number) | null>(null);
  const localAssetDragActiveRef = useRef(false);
  const localAssetDragStartedAtRef = useRef(0);
  const localAssetDragFactsRef = useRef<readonly DragAssetFact[] | null>(null);
  const internalProcessDragRef = useRef<ProcessAssetDragBroadcast | null>(null);
  const bootstrapHydratedLayoutRef = useRef(false);
  const bootstrapLayoutSyncReadyRef = useRef(!shellApi?.getWindowBootstrap);
  const bootstrapHydratedRouteRef = useRef(false);

  useLayoutEffect(() => {
    if (isPrimaryWindowRef) {
      isPrimaryWindowRef.current = isPrimaryWindow;
    }
    internalProcessDragRef.current = processAssetDragState;
    if (processAssetDragStateRef) {
      processAssetDragStateRef.current = processAssetDragState;
    }
  }, [isPrimaryWindow, isPrimaryWindowRef, processAssetDragState, processAssetDragStateRef]);

  // Track window width for compact reference window layout isolation.
  useEffect(() => {
    const onResize = () => setWindowInnerWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Hydrate window bootstrap & Always-on-Top state on mount (StrictMode-safe).
  useEffect(() => {
    if (!shellApi) {
      bootstrapLayoutSyncReadyRef.current = true;
      return;
    }
    let cancelled = false;
    void shellApi
      .windowControl("get-state")
      .then((res) => {
        if (!cancelled && res.ok && typeof res.alwaysOnTop === "boolean") {
          setWindowAlwaysOnTop(res.alwaysOnTop);
        }
      })
      .catch(() => undefined);

    if (shellApi.getWindowBootstrap) {
      void shellApi
        .getWindowBootstrap()
        .then((bootstrap) => {
          if (cancelled) return;
          if (!bootstrap) {
            bootstrapLayoutSyncReadyRef.current = true;
            return;
          }
          setWindowBootstrap(bootstrap);
          setIsPrimaryWindow(Boolean(bootstrap.isPrimary));
          if (typeof bootstrap.windowCount === "number" && bootstrap.windowCount >= 1) {
            setWindowCount(bootstrap.windowCount);
          }
          if (isPrimaryWindowRef) {
            isPrimaryWindowRef.current = Boolean(bootstrap.isPrimary);
          }
          if (bootstrap.windowSessionId) {
            setWindowSessionId(bootstrap.windowSessionId);
          }
          if (bootstrap.initialTransferredTab?.viewerSnapshot) {
            setPendingViewerSnapshot(bootstrap.initialTransferredTab.viewerSnapshot);
          }
          setWindowAlwaysOnTop(Boolean(bootstrap.alwaysOnTop));
          if (!bootstrapHydratedLayoutRef.current && bootstrap.initialLayout) {
            bootstrapHydratedLayoutRef.current = true;
            setLeftOpen(bootstrap.initialLayout.leftOpen);
            setRightOpen(bootstrap.initialLayout.rightOpen);
            if (
              bootstrap.initialLayout.navWidth !== undefined ||
              bootstrap.initialLayout.inspectorWidth !== undefined
            ) {
              applyInitialPanelWidths?.({
                navWidth: bootstrap.initialLayout.navWidth,
                inspectorWidth: bootstrap.initialLayout.inspectorWidth,
              });
            }
            if (bootstrap.initialLayout.cardSize !== undefined) {
              applyInitialCardSize?.(bootstrap.initialLayout.cardSize);
            }
          }
          bootstrapLayoutSyncReadyRef.current = true;
        })
        .catch(() => {
          if (!cancelled) {
            bootstrapLayoutSyncReadyRef.current = true;
          }
        });
    } else {
      bootstrapLayoutSyncReadyRef.current = true;
    }

    const unsubPin = shellApi.onWindowAlwaysOnTopChanged?.((next) => {
      if (!cancelled) setWindowAlwaysOnTop(Boolean(next));
    });
    const unsubPromoted = shellApi.onWindowPrimaryPromoted?.((promoted) => {
      if (!cancelled) {
        setIsPrimaryWindow(Boolean(promoted));
        if (isPrimaryWindowRef) {
          isPrimaryWindowRef.current = Boolean(promoted);
        }
      }
    });
    const unsubWindowCount = shellApi.onWindowCountChanged?.((nextCount) => {
      if (!cancelled) {
        setWindowCount(Math.max(1, nextCount));
      }
    });
    return () => {
      cancelled = true;
      unsubPin?.();
      unsubPromoted?.();
      unsubWindowCount?.();
    };
  }, [
    applyInitialCardSize,
    applyInitialPanelWidths,
    isPrimaryWindowRef,
    setLeftOpen,
    setRightOpen,
    shellApi,
  ]);

  // Apply initialTransferredTab or initialLocation once library & startup restore settle,
  // then acknowledge bootstrap consumption in Main and release the loading cover.
  useEffect(() => {
    if (!windowBootstrap || bootstrapHydratedRouteRef.current) return;
    if (!browserSessionReady) return;
    const { initialTransferredTab, initialLocation } = windowBootstrap;
    if (!library || (!initialTransferredTab && !initialLocation)) {
      bootstrapHydratedRouteRef.current = true;
      shellApi?.ackWindowBootstrap?.();
      setLibraryLoading?.(null);
      return;
    }
    bootstrapHydratedRouteRef.current = true;
    void (async () => {
      try {
        if (initialTransferredTab) {
          await replaceInitialTransferredTab(initialTransferredTab);
        } else if (initialLocation) {
          await navigateToInitialLocation(initialLocation);
        }
      } finally {
        shellApi?.ackWindowBootstrap?.();
        setLibraryLoading?.(null);
      }
    })();
  }, [
    browserSessionReady,
    library,
    navigateToInitialLocation,
    replaceInitialTransferredTab,
    setLibraryLoading,
    shellApi,
    windowBootstrap,
  ]);

  const currentLayoutSnapshot = useMemo<WindowLayoutSnapshot>(
    () => ({
      leftOpen,
      rightOpen,
      navWidth: Math.round(navPanelWidth),
      inspectorWidth: Math.round(inspectorPanelWidth),
      cardSize: Math.round(assetCardSize),
    }),
    [assetCardSize, inspectorPanelWidth, leftOpen, navPanelWidth, rightOpen],
  );

  // Sync per-window layout snapshot back to Main only after bootstrap layout hydration completes.
  useEffect(() => {
    if (!bootstrapLayoutSyncReadyRef.current) return;
    shellApi?.syncWindowLayout?.(currentLayoutSnapshot);
  }, [currentLayoutSnapshot, shellApi, windowBootstrap]);

  const shouldSkipGlobalLayoutPersistence = useMemo(
    () =>
      !isPrimaryWindow ||
      isCompactOrPinnedReferenceWindow({
        alwaysOnTop: windowAlwaysOnTop,
        innerWidth: windowInnerWidth,
      }),
    [isPrimaryWindow, windowAlwaysOnTop, windowInnerWidth],
  );

  // Dynamic OS window title (`{当前激活标签名}（共 N 个标签）— {库名} — Serpent`).
  useEffect(() => {
    const cleanTabTitle = activeTabTitle?.replace(/\s*\*$/, "") ?? null;
    const title = formatWorkspaceWindowTitle({
      activeTabTitle: cleanTabTitle,
      tabCount,
      libraryName: library?.displayName ?? null,
      locale,
    });
    if (typeof document !== "undefined") {
      document.title = title;
    }
    shellApi?.setWindowTitle?.(title);
  }, [activeTabTitle, library?.displayName, locale, shellApi, tabCount]);

  // Toggle Always-on-Top pin state.
  const toggleWindowAlwaysOnTop = useCallback(async () => {
    if (!shellApi) return;
    const result = await shellApi.windowControl("always-on-top-toggle");
    if (result.ok && typeof result.alwaysOnTop === "boolean") {
      setWindowAlwaysOnTop(result.alwaysOnTop);
    }
  }, [shellApi]);

  // Spawn a sibling workspace window in the same process.
  const openLocationInNewWindow = useCallback(
    async (location?: WorkspaceNavLocation | null) => {
      if (!shellApi?.openNewWindow) return;
      await shellApi.openNewWindow({
        location: location ?? null,
        layout: currentLayoutSnapshot,
      });
    },
    [currentLayoutSnapshot, shellApi],
  );

  // Global keyboard shortcuts for `window.new-window` (Ctrl+N / Cmd+N) & `window.toggle-always-on-top` (Ctrl+Alt+T / Ctrl+Cmd+T).
  useEffect(() => {
    return listenForShortcutInputs(
      document,
      (input, event) => {
        if (editableTextFocused || hasActiveModalDialog()) return;
        if (
          matchesRuntimeShortcut("window.new-window", input, shortcutPlatform) ===
          true
        ) {
          event.preventDefault();
          event.stopPropagation();
          void openLocationInNewWindow(null);
          return;
        }
        if (
          matchesRuntimeShortcut(
            "window.toggle-always-on-top",
            input,
            shortcutPlatform,
          ) === true
        ) {
          event.preventDefault();
          event.stopPropagation();
          void toggleWindowAlwaysOnTop();
        }
      },
      false,
    );
  }, [
    editableTextFocused,
    openLocationInNewWindow,
    shortcutPlatform,
    toggleWindowAlwaysOnTop,
  ]);

  // Subscribe to incoming cross-window tab hover and incoming tab dock events.
  useEffect(() => {
    if (!shellApi) return;
    const unsubHover = shellApi.onCrossWindowTabDragHover?.((hover) => {
      if (!hover.active) {
        setIncomingTabDragHover(null);
        return;
      }
      setIncomingTabDragHover({
        active: true,
        title: hover.title,
        icon: hover.icon,
        clientX: hover.clientX,
        clientY: hover.clientY,
        insertIndex: dropIndexResolverRef.current?.(hover.clientX),
      });
    });
    const unsubDock = shellApi.onCrossWindowTabDockIncoming?.((incoming) => {
      setIncomingTabDragHover(null);
      const insertIndex =
        incoming.insertIndex ??
        (incoming.clientX !== undefined
          ? dropIndexResolverRef.current?.(incoming.clientX)
          : undefined);
      if (incoming.tabPayload.viewerSnapshot) {
        setPendingViewerSnapshot(incoming.tabPayload.viewerSnapshot);
      }
      void insertTransferredTab(incoming.tabPayload, insertIndex);
    });
    return () => {
      unsubHover?.();
      unsubDock?.();
    };
  }, [insertTransferredTab, shellApi]);

  const handleCrossWindowTabDragUpdate = useCallback(
    (update: CrossWindowTabDragUpdate) => {
      shellApi?.updateCrossWindowTabDrag?.(update);
    },
    [shellApi],
  );

  const handleCrossWindowTabDragCancel = useCallback(() => {
    shellApi?.cancelCrossWindowTabDrag?.();
  }, [shellApi]);

  const handleCrossWindowTabDrop = useCallback(
    async (drop: CrossWindowTabDropGesture) => {
      if (!shellApi?.completeCrossWindowTabDrop) return;
      const extracted = extractTransferableTab(drop.tabId);
      if (!extracted) return;
      const viewerSnapshot =
        drop.tabId === activeTabId && extracted.tab.location.kind === "preview"
          ? captureActiveViewerSnapshot()
          : null;
      const sourceTabCount = tabCount;
      const result = await shellApi.completeCrossWindowTabDrop({
        tabPayload: {
          tab: extracted.tab,
          navEntries: extracted.navEntries,
          ...(viewerSnapshot ? { viewerSnapshot } : {}),
        },
        tabCountInSource: sourceTabCount,
        screenX: drop.screenX,
        screenY: drop.screenY,
        clientX: drop.clientX,
        clientY: drop.clientY,
        firstTabCenterOffsetX: drop.firstTabCenterOffsetX,
        firstTabCenterOffsetY: drop.firstTabCenterOffsetY,
        layout: currentLayoutSnapshot,
      });
      if (
        (result.outcome === "torn-off" || result.outcome === "docked") &&
        sourceTabCount > 1
      ) {
        await detachTabForTransfer(drop.tabId);
      }
    },
    [
      activeTabId,
      captureActiveViewerSnapshot,
      currentLayoutSnapshot,
      detachTabForTransfer,
      extractTransferableTab,
      shellApi,
      tabCount,
    ],
  );

  // Unsaved draft close guard for individual window close.
  const dirtySummary = useMemo(
    () => (dirtyDraftLabels.length > 0 ? dirtyDraftLabels.join("、") : null),
    [dirtyDraftLabels],
  );
  const hasDirtyDrafts = dirtyDraftLabels.length > 0;

  useEffect(() => {
    shellApi?.setWindowHasUnsavedDrafts?.(hasDirtyDrafts, dirtySummary);
  }, [dirtySummary, hasDirtyDrafts, shellApi]);

  useEffect(() => {
    if (!shellApi?.onWindowCloseRequested) return;
    return shellApi.onWindowCloseRequested(() => {
      if (!hasDirtyDrafts) {
        shellApi.confirmWindowClose?.();
        return;
      }
      setUnsavedWindowClosePromptOpen(true);
    });
  }, [hasDirtyDrafts, shellApi]);

  const confirmDiscardAndCloseWindow = useCallback(() => {
    setUnsavedWindowClosePromptOpen(false);
    shellApi?.setWindowHasUnsavedDrafts?.(false, null);
    shellApi?.confirmWindowClose?.();
  }, [shellApi]);

  // Process-wide cross-window asset drag broadcast & cleanup.
  const clearAssetDropVisuals = useCallback(() => {
    setCanvasDropHighlight(null);
    setDropActionBadge(null);
  }, []);

  const broadcastAssetDragEnd = useCallback(() => {
    localAssetDragActiveRef.current = false;
    localAssetDragFactsRef.current = null;
    internalProcessDragRef.current = null;
    if (processAssetDragStateRef) {
      processAssetDragStateRef.current = null;
    }
    clearAssetDropVisuals();
    setProcessAssetDragState(null);
    shellApi?.setProcessAssetDragState?.({ active: false });
  }, [clearAssetDropVisuals, processAssetDragStateRef, shellApi]);

  useEffect(() => {
    let deferredCleanupTimer: ReturnType<typeof setTimeout> | null = null;
    const unsub = shellApi?.onProcessAssetDragState?.((state) => {
      if (!state.active) {
        internalProcessDragRef.current = null;
        if (processAssetDragStateRef) {
          processAssetDragStateRef.current = null;
        }
        setProcessAssetDragState(null);
        clearAssetDropVisuals();
      } else {
        internalProcessDragRef.current = state;
        if (processAssetDragStateRef) {
          processAssetDragStateRef.current = state;
        }
        setProcessAssetDragState(state);
      }
    });
    const onGlobalEnd = () => {
      localAssetDragActiveRef.current = false;
      localAssetDragFactsRef.current = null;
      clearAssetDropVisuals();
      if (deferredCleanupTimer !== null) {
        clearTimeout(deferredCleanupTimer);
      }
      deferredCleanupTimer = setTimeout(() => {
        deferredCleanupTimer = null;
        if (internalProcessDragRef.current?.active) {
          broadcastAssetDragEnd();
        }
      }, 0);
    };
    const onUnpressedPointerAfterDrag = (event: MouseEvent) => {
      const activeBroadcast = internalProcessDragRef.current;
      const isAnyDragTracked =
        localAssetDragActiveRef.current || Boolean(activeBroadcast?.active);
      if (!isAnyDragTracked || event.buttons !== 0) return;
      const startedAt =
        activeBroadcast?.startedAt ?? localAssetDragStartedAtRef.current;
      if (startedAt > 0 && Date.now() - startedAt > 180) {
        broadcastAssetDragEnd();
      }
    };
    window.addEventListener("dragend", onGlobalEnd, true);
    window.addEventListener("drop", onGlobalEnd, true);
    window.addEventListener("mousemove", onUnpressedPointerAfterDrag, true);
    return () => {
      unsub?.();
      if (deferredCleanupTimer !== null) {
        clearTimeout(deferredCleanupTimer);
      }
      window.removeEventListener("dragend", onGlobalEnd, true);
      window.removeEventListener("drop", onGlobalEnd, true);
      window.removeEventListener("mousemove", onUnpressedPointerAfterDrag, true);
    };
  }, [broadcastAssetDragEnd, clearAssetDropVisuals, processAssetDragStateRef, shellApi]);

  const broadcastAssetDragStart = useCallback(
    (assets: readonly DragAssetFact[], sourceFolderId: string | null) => {
      if (!library || assets.length === 0) return;
      const startedAt = Date.now();
      localAssetDragActiveRef.current = true;
      localAssetDragStartedAtRef.current = startedAt;
      localAssetDragFactsRef.current = assets;
      const payload: ProcessAssetDragBroadcast = {
        active: true,
        startedAt,
        sourceWindowId: windowBootstrap?.windowId,
        libraryId: library.libraryId,
        sourceFolderId,
        assets,
      };
      internalProcessDragRef.current = payload;
      if (processAssetDragStateRef) {
        processAssetDragStateRef.current = payload;
      }
      setProcessAssetDragState(payload);
      shellApi?.setProcessAssetDragState?.(payload);
    },
    [library, processAssetDragStateRef, shellApi, windowBootstrap?.windowId],
  );

  // Center canvas cross-window asset drag handlers (capture phase so external import never hijacks internal assets).
  const handleCanvasDragOverCapture = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (previewOpen || !library) return;
      const drag = resolveActiveAssetDragFacts({
        transfer: event.dataTransfer,
        currentLibraryId: library.libraryId,
        processDrag: internalProcessDragRef.current ?? processAssetDragState,
        localDragActive: localAssetDragActiveRef.current,
        localFallbackFacts: localAssetDragFactsRef.current,
      });
      if (!drag) return;

      const folderCard = (event.target as Element | null)?.closest?.(
        ".folder-card:not(.is-trashed-folder)",
      );
      const mode = resolveCrossWindowAssetDropMode(event, isMac);
      if (folderCard) {
        const cardFolderId = folderCard.getAttribute("data-folder-id");
        setCanvasDropHighlight(null);
        if (cardFolderId) {
          const info = resolveFolderDisplayName(
            cardFolderId,
            folders,
            linkedFolders,
            t("scope.rootFolder"),
          );
          setDropActionBadge({
            visible: true,
            allowed: !info.offline,
            icon: mode === "copy" ? "copy" : "folder",
            text:
              mode === "copy"
                ? t("multiWindow.dropCopyToFolder", { name: info.name })
                : t("multiWindow.dropMoveToFolder", { name: info.name }),
            clientX: event.clientX,
            clientY: event.clientY,
          });
        }
        return;
      }

      const plan = evaluateCanvasAssetDrop({
        drag,
        mode,
        assetScope,
        showTrash,
        showTagManagement,
        showPluginSidebarView,
        activeCollectionId,
        activeSmartCollectionId,
        activeTagId,
        findSimilarActive,
        readOnly: library.readOnly === true,
        folders,
        linkedFolders,
        collections,
        t,
      });

      if (!drag.isCrossWindow && !plan.allowed) {
        setCanvasDropHighlight(null);
        setDropActionBadge(null);
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (!plan.allowed) {
        event.dataTransfer.dropEffect = "none";
        setCanvasDropHighlight("forbidden");
        setDropActionBadge({
          visible: true,
          allowed: false,
          icon: "warning",
          text: plan.badgeText,
          clientX: event.clientX,
          clientY: event.clientY,
        });
        return;
      }

      event.dataTransfer.dropEffect = mode === "copy" ? "copy" : "move";
      setCanvasDropHighlight("allowed");
      setDropActionBadge({
        visible: true,
        allowed: true,
        icon:
          plan.kind === "move-to-trash"
            ? "trash"
            : plan.kind === "add-to-collection"
              ? "collection"
              : mode === "copy"
                ? "copy"
                : "folder",
        text: plan.badgeText,
        clientX: event.clientX,
        clientY: event.clientY,
      });
    },
    [
      activeCollectionId,
      activeSmartCollectionId,
      activeTagId,
      assetScope,
      collections,
      findSimilarActive,
      folders,
      isMac,
      library,
      linkedFolders,
      previewOpen,
      processAssetDragState,
      showPluginSidebarView,
      showTagManagement,
      showTrash,
      t,
    ],
  );

  const handleCanvasDragLeave = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
        return;
      }
      clearAssetDropVisuals();
    },
    [clearAssetDropVisuals],
  );

  const handleCanvasDropCapture = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (previewOpen || !library) return;
      const drag = resolveActiveAssetDragFacts({
        transfer: event.dataTransfer,
        currentLibraryId: library.libraryId,
        processDrag: internalProcessDragRef.current ?? processAssetDragState,
        localDragActive: localAssetDragActiveRef.current,
        localFallbackFacts: localAssetDragFactsRef.current,
      });
      if (!drag) return;

      const folderCard = (event.target as Element | null)?.closest?.(
        ".folder-card:not(.is-trashed-folder)",
      );
      if (folderCard) {
        clearAssetDropVisuals();
        return;
      }

      const mode = resolveCrossWindowAssetDropMode(event, isMac);
      const snapshotFacts = [...drag.assets];
      const snapshotSourceFolderId = drag.sourceFolderId;
      const snapshotIsCrossWindow = drag.isCrossWindow;
      const droppedFiles = Array.from(event.dataTransfer?.files ?? []);
      const isNativeOsFileDrop =
        droppedFiles.length > 0 &&
        !supportsManagedAssetDrag(event.dataTransfer);

      clearAssetDropVisuals();
      event.preventDefault();
      event.stopPropagation();

      const executePlan = (verifiedFacts: readonly DragAssetFact[]) => {
        const plan = evaluateCanvasAssetDrop({
          drag: {
            ...drag,
            assets: verifiedFacts,
          },
          mode,
          assetScope,
          showTrash,
          showTagManagement,
          showPluginSidebarView,
          activeCollectionId,
          activeSmartCollectionId,
          activeTagId,
          findSimilarActive,
          readOnly: library.readOnly === true,
          folders,
          linkedFolders,
          collections,
          t,
        });
        broadcastAssetDragEnd();
        if (!plan.allowed) return;
        const execContext: AssetDropExecutionContext = {
          factsOverride: verifiedFacts,
          ...(snapshotSourceFolderId !== undefined
            ? { sourceFolderIdOverride: snapshotSourceFolderId }
            : {}),
          isCrossWindow: snapshotIsCrossWindow,
        };
        if (plan.kind === "move-to-folder" || plan.kind === "copy-to-folder") {
          onMoveOrCopyAssetsToFolder(
            plan.targetFolderId,
            plan.assetIds,
            plan.mode,
            execContext,
          );
        } else if (plan.kind === "add-to-collection") {
          onAddAssetsToCollection(
            plan.collectionId,
            plan.assetIds,
            plan.mode,
            execContext,
          );
        } else if (plan.kind === "move-to-trash") {
          onMoveAssetsToTrash(plan.assetIds, execContext);
        }
      };

      // Native OS file drags must be verified against the open library so a
      // stale processAssetDragState after a cancelled native drag never hijacks
      // a subsequent Finder / File Explorer external file drop.
      if (isNativeOsFileDrop && onResolveManagedAssetDrop) {
        const importPayload = externalImportPayload(event.dataTransfer);
        void onResolveManagedAssetDrop(droppedFiles).then((resolvedIds) => {
          if (resolvedIds.length === 0) {
            broadcastAssetDragEnd();
            const fallbackFolderId =
              !showTrash &&
              !activeCollectionId &&
              !activeSmartCollectionId &&
              !activeTagId &&
              assetScope !== "all" &&
              assetScope !== "root"
                ? assetScope
                : undefined;
            onFallbackExternalFilesDrop?.(
              importPayload.files,
              fallbackFolderId,
              activeCollectionId ?? undefined,
              importPayload,
            );
            return;
          }
          const factById = new Map(
            snapshotFacts.map((fact) => [fact.assetId, fact]),
          );
          const verifiedFacts: DragAssetFact[] = resolvedIds.map(
            (id) =>
              factById.get(id) ?? {
                assetId: id,
                locationKind: "managed",
                availability: "available",
                deletedAt: null,
              },
          );
          executePlan(verifiedFacts);
        });
        return;
      }

      executePlan(snapshotFacts);
    },
    [
      activeCollectionId,
      activeSmartCollectionId,
      activeTagId,
      assetScope,
      broadcastAssetDragEnd,
      clearAssetDropVisuals,
      collections,
      findSimilarActive,
      folders,
      isMac,
      library,
      linkedFolders,
      onAddAssetsToCollection,
      onFallbackExternalFilesDrop,
      onMoveAssetsToTrash,
      onMoveOrCopyAssetsToFolder,
      onResolveManagedAssetDrop,
      previewOpen,
      processAssetDragState,
      showPluginSidebarView,
      showTagManagement,
      showTrash,
      t,
    ],
  );

  const consumePendingViewerSnapshot = useCallback(
    (assetId: string): TransferredViewerSnapshot | null => {
      if (!pendingViewerSnapshot || pendingViewerSnapshot.assetId !== assetId) {
        return null;
      }
      return pendingViewerSnapshot;
    },
    [pendingViewerSnapshot],
  );

  const clearPendingViewerSnapshot = useCallback((assetId?: string) => {
    setPendingViewerSnapshot((current) => {
      if (!current) return null;
      if (assetId && current.assetId !== assetId) return current;
      return null;
    });
  }, []);

  return {
    windowSessionId,
    windowBootstrap,
    isPrimaryWindow,
    windowCount,
    windowAlwaysOnTop,
    toggleWindowAlwaysOnTop,
    openLocationInNewWindow,
    shouldSkipGlobalLayoutPersistence,
    incomingTabDragHover,
    dropIndexResolverRef,
    handleCrossWindowTabDragUpdate,
    handleCrossWindowTabDragCancel,
    handleCrossWindowTabDrop,
    processAssetDragState,
    broadcastAssetDragStart,
    broadcastAssetDragEnd,
    canvasDropHighlight,
    dropActionBadge,
    setSidebarDropActionBadge: setDropActionBadge,
    handleCanvasDragOverCapture,
    handleCanvasDragLeave,
    handleCanvasDropCapture,
    unsavedWindowClosePromptOpen,
    dirtySummary,
    dismissUnsavedWindowClosePrompt: () => setUnsavedWindowClosePromptOpen(false),
    confirmDiscardAndCloseWindow,
    pendingViewerSnapshot,
    consumePendingViewerSnapshot,
    clearPendingViewerSnapshot,
  };
}
