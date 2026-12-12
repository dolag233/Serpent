import { app, BrowserWindow, ipcMain, screen } from "electron";

import { createTabDragPreviewOverlay } from "../tab-drag-preview-window";

import {
  computeTearOffWindowBounds,
  TOP_BAR_TAB_BAR_HIT_HEIGHT_PX,
  windowLayoutSnapshotSchema,
  type CrossWindowTabDockIncomingEvent,
  type CrossWindowTabDragHoverEvent,
  type CrossWindowTabDragUpdate,
  type CrossWindowTabDropRequest,
  type CrossWindowTabDropResult,
  type OpenInNewWindowRequest,
  type ProcessAssetDragBroadcast,
  type WindowBootstrapState,
  type WindowBounds,
} from "../../shared/multi-window";
import {
  MULTI_WINDOW_ACK_BOOTSTRAP_CHANNEL,
  MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL,
  MULTI_WINDOW_BOOTSTRAP_CHANNEL,
  MULTI_WINDOW_CLOSE_GUARD_STATE_CHANNEL,
  MULTI_WINDOW_CONFIRM_CLOSE_CHANNEL,
  MULTI_WINDOW_OPEN_NEW_CHANNEL,
  MULTI_WINDOW_SET_TITLE_CHANNEL,
  MULTI_WINDOW_SYNC_LAYOUT_CHANNEL,
  MULTI_WINDOW_TAB_DOCK_INCOMING_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_CANCEL_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_DROP_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_UPDATE_CHANNEL,
} from "../../shared/protocol/channels";
import type { DesktopUserStateStore } from "../desktop-user-state-store";
import { sendToLiveWebContents } from "../web-contents-send";
import {
  broadcastToWorkspaceWindows,
  isAuthorizedWindowSender,
  resolveWindowForSender,
  type MainRuntimeContext,
} from "./runtime-context";
import type { MainWindowCoordinator } from "./window-coordinator";

const MAX_DOCKABLE_WORKSPACE_TABS = 50;

export function registerMultiWindowIpc(
  ctx: MainRuntimeContext,
  windowCoordinator: MainWindowCoordinator,
  desktopUserStateStore?: DesktopUserStateStore,
): void {
  const hoveredTargetBySourceWindowId = new Map<
    number,
    { targetWindowId: number; tabId: string }
  >();
  let activeAssetDragSourceWindowId: number | undefined;
  const tabDragPreview = createTabDragPreviewOverlay();
  windowCoordinator.onWorkspaceWindowClosed((closedId) => {
    tabDragPreview.hide(closedId);
  });
  app.once("before-quit", () => {
    tabDragPreview.destroy();
  });

  function resolveScreenPoint(
    sourceWindow: BrowserWindow,
    rawScreenX: number,
    rawScreenY: number,
    clientX?: number,
    clientY?: number,
  ): { x: number; y: number } {
    const hasClientPoint =
      typeof clientX === "number" &&
      Number.isFinite(clientX) &&
      typeof clientY === "number" &&
      Number.isFinite(clientY);
    const contentBounds = sourceWindow.getContentBounds();
    const clientDerived = hasClientPoint
      ? {
          x: Math.round(contentBounds.x + clientX),
          y: Math.round(contentBounds.y + clientY),
        }
      : {
          x: Math.round(rawScreenX),
          y: Math.round(rawScreenY),
        };

    // Synthetic E2E pointer gestures dispatch clientX/clientY without moving
    // the OS hardware cursor; derive global DIP coordinates directly from
    // Electron's authoritative getContentBounds() + renderer client offsets.
    if (process.env.SERPENT_E2E === "1") {
      return clientDerived;
    }

    try {
      const osCursor = screen.getCursorScreenPoint();
      if (Number.isFinite(osCursor.x) && Number.isFinite(osCursor.y)) {
        return {
          x: Math.round(osCursor.x),
          y: Math.round(osCursor.y),
        };
      }
    } catch {
      // Fall back to content-bounds-derived DIP point if cursor query fails.
    }
    return clientDerived;
  }

  function resolveWindowLibraryId(windowId: number): string | null {
    const routerLib = ctx.windowRouter.context(windowId)?.libraryId ?? null;
    if (routerLib) return routerLib;
    return desktopUserStateStore?.getForWindow(windowId)?.libraryId ?? null;
  }

  function clearHoverForSource(
    sourceWindowId: number,
    fallbackTabId = "",
  ): void {
    const prev = hoveredTargetBySourceWindowId.get(sourceWindowId);
    if (!prev) return;
    hoveredTargetBySourceWindowId.delete(sourceWindowId);
    const prevTarget = ctx.windowRouter.window(prev.targetWindowId);
    if (prevTarget && !prevTarget.isDestroyed()) {
      const clearEvent: CrossWindowTabDragHoverEvent = {
        active: false,
        sourceWindowId,
        tabId: fallbackTabId || prev.tabId,
        title: "",
        icon: "file",
        clientX: 0,
        clientY: 0,
      };
      sendToLiveWebContents(
        prevTarget.webContents,
        MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL,
        clearEvent,
      );
    }
  }

  function findHoveredTabBarTargetWindow(
    sourceWindowId: number,
    screenX: number,
    screenY: number,
  ): { window: BrowserWindow; contentBounds: WindowBounds } | null {
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) {
      return null;
    }
    const sourceLibraryId = resolveWindowLibraryId(sourceWindowId);
    if (!sourceLibraryId) {
      return null;
    }

    const seen = new Set<number>();
    const rawCandidates: BrowserWindow[] = [];

    for (const win of BrowserWindow.getAllWindows()) {
      if (win.id === sourceWindowId || seen.has(win.id)) continue;
      if (!windowCoordinator.isWorkspaceWindowTargetable(win)) continue;
      seen.add(win.id);
      rawCandidates.push(win);
    }

    for (const win of ctx.windowRouter.windows()) {
      if (win.id === sourceWindowId || seen.has(win.id)) continue;
      if (!windowCoordinator.isWorkspaceWindowTargetable(win)) continue;
      seen.add(win.id);
      rawCandidates.push(win);
    }

    // Prioritize Always-on-Top windows over regular windows so a floating
    // pinned reference window overlapping a background window wins hit-testing.
    const orderedCandidates = [
      ...rawCandidates.filter((win) => win.isAlwaysOnTop()),
      ...rawCandidates.filter((win) => !win.isAlwaysOnTop()),
    ];

    for (const candidate of orderedCandidates) {
      const targetLibraryId = resolveWindowLibraryId(candidate.id);
      if (!targetLibraryId || targetLibraryId !== sourceLibraryId) {
        continue;
      }
      const targetTabCount =
        desktopUserStateStore?.getForWindow(candidate.id)?.tabs?.length ?? 0;
      if (targetTabCount >= MAX_DOCKABLE_WORKSPACE_TABS) {
        continue;
      }

      const contentBounds = candidate.getContentBounds();
      const frameBounds = candidate.getBounds();
      const topY = Math.min(frameBounds.y, contentBounds.y);
      if (
        screenX >= contentBounds.x &&
        screenX <= contentBounds.x + contentBounds.width &&
        screenY >= topY - 8 &&
        screenY <= contentBounds.y + TOP_BAR_TAB_BAR_HIT_HEIGHT_PX + 12
      ) {
        return { window: candidate, contentBounds };
      }
    }

    return null;
  }

  windowCoordinator.onWorkspaceWindowClosed((closedWindowId) => {
    clearHoverForSource(closedWindowId);
    for (const [sourceId, hovered] of hoveredTargetBySourceWindowId.entries()) {
      if (hovered.targetWindowId === closedWindowId) {
        hoveredTargetBySourceWindowId.delete(sourceId);
      }
    }
    if (activeAssetDragSourceWindowId === closedWindowId) {
      activeAssetDragSourceWindowId = undefined;
      const clearPayload: ProcessAssetDragBroadcast = {
        active: false,
        sourceWindowId: closedWindowId,
      };
      broadcastToWorkspaceWindows(
        ctx,
        MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL,
        clearPayload,
      );
    }
  });

  ipcMain.handle(
    MULTI_WINDOW_BOOTSTRAP_CHANNEL,
    (event): WindowBootstrapState | null => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return null;
      }
      const win = resolveWindowForSender(ctx, event.sender);
      if (!win || win.isDestroyed()) {
        return null;
      }
      return windowCoordinator.consumeWindowBootstrapState(win.id);
    },
  );

  ipcMain.on(MULTI_WINDOW_ACK_BOOTSTRAP_CHANNEL, (event) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const win = resolveWindowForSender(ctx, event.sender);
    if (!win || win.isDestroyed()) return;
    windowCoordinator.ackWindowBootstrapState(win.id);
  });

  ipcMain.handle(
    MULTI_WINDOW_OPEN_NEW_CHANNEL,
    async (event, rawRequest: unknown): Promise<boolean> => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return false;
      }
      const sourceWindow = resolveWindowForSender(ctx, event.sender);
      const req =
        typeof rawRequest === "object" && rawRequest !== null
          ? (rawRequest as OpenInNewWindowRequest)
          : {};
      const parsedLayout = req.layout
        ? windowLayoutSnapshotSchema.safeParse(req.layout)
        : null;
      await windowCoordinator.openCascadedWorkspaceWindow({
        sourceWindowId: sourceWindow?.id,
        initialLocation: req.location ?? null,
        initialLayout:
          parsedLayout && parsedLayout.success ? parsedLayout.data : undefined,
      });
      return true;
    },
  );

  ipcMain.on(MULTI_WINDOW_SYNC_LAYOUT_CHANNEL, (event, rawLayout: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const win = resolveWindowForSender(ctx, event.sender);
    if (!win || win.isDestroyed()) return;
    const parsed = windowLayoutSnapshotSchema.safeParse(rawLayout);
    if (!parsed.success) return;
    windowCoordinator.updateWindowLayout(win.id, parsed.data);
  });

  ipcMain.on(MULTI_WINDOW_SET_TITLE_CHANNEL, (event, rawPayload: unknown) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const win = resolveWindowForSender(ctx, event.sender);
    if (!win || win.isDestroyed()) return;
    const title =
      typeof rawPayload === "string"
        ? rawPayload
        : typeof rawPayload === "object" &&
            rawPayload !== null &&
            "title" in rawPayload &&
            typeof (rawPayload as { title?: unknown }).title === "string"
          ? (rawPayload as { title: string }).title
          : null;
    if (!title || title.length === 0 || title.length > 300) return;
    win.setTitle(title);
  });

  ipcMain.on(
    MULTI_WINDOW_CLOSE_GUARD_STATE_CHANNEL,
    (event, rawPayload: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) return;
      const win = resolveWindowForSender(ctx, event.sender);
      if (!win || win.isDestroyed()) return;
      if (typeof rawPayload !== "object" || rawPayload === null) return;
      const record = rawPayload as { dirty?: unknown; summary?: unknown };
      const dirty = Boolean(record.dirty);
      const summary =
        typeof record.summary === "string" ? record.summary.slice(0, 200) : null;
      windowCoordinator.setWindowCloseGuardState(win.id, dirty, summary);
    },
  );

  ipcMain.on(MULTI_WINDOW_CONFIRM_CLOSE_CHANNEL, (event) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const win = resolveWindowForSender(ctx, event.sender);
    if (!win || win.isDestroyed()) return;
    windowCoordinator.confirmWindowClose(win.id);
  });

  ipcMain.on(
    MULTI_WINDOW_TAB_DRAG_UPDATE_CHANNEL,
    (event, rawUpdate: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) return;
      const sourceWindow = resolveWindowForSender(ctx, event.sender);
      if (!sourceWindow || sourceWindow.isDestroyed()) return;
      if (typeof rawUpdate !== "object" || rawUpdate === null) return;
      const update = rawUpdate as CrossWindowTabDragUpdate;
      if (
        typeof update.tabId !== "string" ||
        !Number.isFinite(update.screenX) ||
        !Number.isFinite(update.screenY)
      ) {
        return;
      }

      if (
        ctx.windowRouter.windows().length <= 1 &&
        typeof update.tabCount === "number" &&
        update.tabCount <= 1
      ) {
        clearHoverForSource(sourceWindow.id, update.tabId);
        tabDragPreview.hide(sourceWindow.id);
        return;
      }

      const point = resolveScreenPoint(
        sourceWindow,
        update.screenX,
        update.screenY,
        update.clientX,
        update.clientY,
      );
      const hit = findHoveredTabBarTargetWindow(
        sourceWindow.id,
        point.x,
        point.y,
      );
      const prev = hoveredTargetBySourceWindowId.get(sourceWindow.id);

      if (!hit) {
        clearHoverForSource(sourceWindow.id, update.tabId);
        tabDragPreview.showOrMove({
          sourceWindowId: sourceWindow.id,
          screenX: point.x,
          screenY: point.y,
          title:
            typeof update.title === "string" ? update.title.slice(0, 200) : "",
          icon:
            typeof update.icon === "string" && update.icon.length > 0
              ? update.icon.slice(0, 64)
              : "folder",
          hintText:
            typeof update.hintText === "string"
              ? update.hintText.slice(0, 200)
              : "",
          theme: update.theme === "light" ? "light" : "dark",
        });
        return;
      }

      tabDragPreview.hide(sourceWindow.id);

      if (prev && prev.targetWindowId !== hit.window.id) {
        clearHoverForSource(sourceWindow.id, update.tabId);
      }

      hoveredTargetBySourceWindowId.set(sourceWindow.id, {
        targetWindowId: hit.window.id,
        tabId: update.tabId,
      });

      const hoverEvent: CrossWindowTabDragHoverEvent = {
        active: true,
        sourceWindowId: sourceWindow.id,
        tabId: update.tabId,
        title:
          typeof update.title === "string" ? update.title.slice(0, 200) : "",
        icon:
          typeof update.icon === "string" && update.icon.length > 0
            ? update.icon.slice(0, 64)
            : "file",
        clientX: Math.round(point.x - hit.contentBounds.x),
        clientY: Math.round(point.y - hit.contentBounds.y),
      };
      sendToLiveWebContents(
        hit.window.webContents,
        MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL,
        hoverEvent,
      );
    },
  );

  ipcMain.on(MULTI_WINDOW_TAB_DRAG_CANCEL_CHANNEL, (event) => {
    if (!isAuthorizedWindowSender(ctx, event.sender)) return;
    const sourceWindow = resolveWindowForSender(ctx, event.sender);
    if (!sourceWindow) return;
    clearHoverForSource(sourceWindow.id);
    tabDragPreview.hide(sourceWindow.id);
  });

  ipcMain.handle(
    MULTI_WINDOW_TAB_DRAG_DROP_CHANNEL,
    async (event, rawRequest: unknown): Promise<CrossWindowTabDropResult> => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return { outcome: "cancelled" };
      }
      const sourceWindow = resolveWindowForSender(ctx, event.sender);
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return { outcome: "cancelled" };
      }
      tabDragPreview.hide(sourceWindow.id);
      if (typeof rawRequest !== "object" || rawRequest === null) {
        clearHoverForSource(sourceWindow.id);
        return { outcome: "cancelled" };
      }
      const req = rawRequest as CrossWindowTabDropRequest;
      if (
        !req.tabPayload ||
        typeof req.tabPayload !== "object" ||
        !Number.isFinite(req.screenX) ||
        !Number.isFinite(req.screenY)
      ) {
        clearHoverForSource(sourceWindow.id);
        return { outcome: "cancelled" };
      }

      const tabId =
        typeof req.tabPayload.tab?.id === "string" ? req.tabPayload.tab.id : "";
      clearHoverForSource(sourceWindow.id, tabId);

      if (
        ctx.windowRouter.windows().length <= 1 &&
        req.tabCountInSource <= 1
      ) {
        return { outcome: "cancelled" };
      }

      const point = resolveScreenPoint(
        sourceWindow,
        req.screenX,
        req.screenY,
        req.clientX,
        req.clientY,
      );
      const hit = findHoveredTabBarTargetWindow(
        sourceWindow.id,
        point.x,
        point.y,
      );
      const sourceMeta = windowCoordinator.getWindowMeta(sourceWindow.id);

      // 1. Docked into another window's top tab bar
      if (hit) {
        if (
          req.tabCountInSource <= 1 &&
          sourceMeta?.hasUnsavedDrafts &&
          !sourceMeta.closeConfirmed
        ) {
          windowCoordinator.promptUnsavedWindowClose(sourceWindow.id);
          return { outcome: "cancelled" };
        }

        const incomingEvent: CrossWindowTabDockIncomingEvent = {
          tabPayload: req.tabPayload,
          clientX: Math.round(point.x - hit.contentBounds.x),
          clientY: Math.round(point.y - hit.contentBounds.y),
        };
        sendToLiveWebContents(
          hit.window.webContents,
          MULTI_WINDOW_TAB_DOCK_INCOMING_CHANNEL,
          incomingEvent,
        );
        windowCoordinator.activateWorkspaceWindow(hit.window.id);

        if (req.tabCountInSource <= 1) {
          windowCoordinator.destroyEmptiedSourceWindow(sourceWindow.id);
        }
        return {
          outcome: "docked",
          targetWindowId: hit.window.id,
        };
      }

      const { displays, primaryWorkArea } =
        windowCoordinator.getDisplayWorkAreas();
      const minSize = windowCoordinator.getMinSize();
      const sourceNormalBounds = windowCoordinator.getWindowNormalBounds(
        sourceWindow.id,
      );

      // 2. Single-tab source window dropped on empty screen: relocate window directly
      if (req.tabCountInSource <= 1) {
        if (sourceWindow.isMaximized()) {
          sourceWindow.unmaximize();
        }
        const movedBounds = computeTearOffWindowBounds({
          dropScreenX: point.x,
          dropScreenY: point.y,
          width: sourceNormalBounds.width,
          height: sourceNormalBounds.height,
          firstTabCenterOffsetX: req.firstTabCenterOffsetX,
          firstTabCenterOffsetY: req.firstTabCenterOffsetY,
          displays,
          primaryWorkArea,
          minSize,
        });
        sourceWindow.setBounds(movedBounds);
        if (sourceMeta) {
          sourceMeta.normalBounds = movedBounds;
        }
        windowCoordinator.schedulePersistMultiWindowSession();
        windowCoordinator.activateWorkspaceWindow(sourceWindow.id);
        return {
          outcome: "moved-window",
          targetWindowId: sourceWindow.id,
        };
      }

      // 3. Multi-tab tear-off: spawn & focus a new sibling window aligned to cursor
      const newBounds = computeTearOffWindowBounds({
        dropScreenX: point.x,
        dropScreenY: point.y,
        width: sourceNormalBounds.width,
        height: sourceNormalBounds.height,
        firstTabCenterOffsetX: req.firstTabCenterOffsetX,
        firstTabCenterOffsetY: req.firstTabCenterOffsetY,
        displays,
        primaryWorkArea,
        minSize,
      });
      const parsedLayout = req.layout
        ? windowLayoutSnapshotSchema.safeParse(req.layout)
        : null;
      const newWindow = await windowCoordinator.createWorkspaceWindow({
        bounds: newBounds,
        hasExplicitPosition: true,
        initialTransferredTab: req.tabPayload,
        initialLayout:
          (parsedLayout && parsedLayout.success ? parsedLayout.data : null) ??
          sourceMeta?.layout ??
          null,
        focus: true,
      });
      return {
        outcome: "torn-off",
        targetWindowId: newWindow.id,
      };
    },
  );

  ipcMain.on(
    MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL,
    (event, rawState: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) return;
      const senderWindow = resolveWindowForSender(ctx, event.sender);
      if (typeof rawState !== "object" || rawState === null) return;
      const state = rawState as ProcessAssetDragBroadcast;
      if (typeof state.active !== "boolean") return;

      if (state.active) {
        activeAssetDragSourceWindowId = senderWindow?.id;
        const broadcastPayload: ProcessAssetDragBroadcast = {
          active: true,
          startedAt:
            typeof state.startedAt === "number" &&
            Number.isFinite(state.startedAt)
              ? state.startedAt
              : Date.now(),
          ...(senderWindow ? { sourceWindowId: senderWindow.id } : {}),
          ...(typeof state.libraryId === "string"
            ? { libraryId: state.libraryId }
            : {}),
          ...(state.sourceFolderId === null ||
          typeof state.sourceFolderId === "string"
            ? { sourceFolderId: state.sourceFolderId }
            : {}),
          ...(Array.isArray(state.assets) ? { assets: state.assets } : {}),
        };
        broadcastToWorkspaceWindows(
          ctx,
          MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL,
          broadcastPayload,
        );
      } else {
        if (
          senderWindow === undefined ||
          activeAssetDragSourceWindowId === undefined ||
          activeAssetDragSourceWindowId === senderWindow.id
        ) {
          activeAssetDragSourceWindowId = undefined;
        }
        const clearPayload: ProcessAssetDragBroadcast = {
          active: false,
          ...(senderWindow ? { sourceWindowId: senderWindow.id } : {}),
        };
        broadcastToWorkspaceWindows(
          ctx,
          MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL,
          clearPayload,
        );
      }
    },
  );
}
