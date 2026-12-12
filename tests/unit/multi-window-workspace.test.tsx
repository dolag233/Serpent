// @vitest-environment happy-dom

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  multiWindowSessionFilePath,
  readPersistedMultiWindowSession,
  resolveStartupWindowSpecs,
  writePersistedMultiWindowSession,
} from "../../src/main/multi-window-session-store";
import {
  evaluateCanvasAssetDrop,
  resolveActiveAssetDragFacts,
  resolveCrossWindowAssetDropMode,
} from "../../src/renderer/cross-window-asset-dnd";
import { LocaleProvider } from "../../src/renderer/i18n";
import { createWorkspaceNavHistory } from "../../src/renderer/workspace-nav-history";
import {
  addWorkspaceTab,
  createWorkspaceTabs,
  detachWorkspaceTab,
  insertWorkspaceTabSession,
  MAX_WORKSPACE_TABS,
  type WorkspaceTabSession,
} from "../../src/renderer/workspace-tabs";
import {
  readWorkspaceTabsSession,
  workspaceTabsSessionKey,
  writeWorkspaceTabsSession,
} from "../../src/renderer/workspace-tabs-session";
import {
  resolveWorkspaceTabDropInsertIndex,
  WorkspaceTabs,
} from "../../src/renderer/WorkspaceTabs";
import { shouldHideWindowOnClose } from "../../src/shared/window-controls";

function makePointerEvent(
  type: string,
  init: {
    pointerId?: number;
    button?: number;
    clientX: number;
    clientY: number;
    screenX?: number;
    screenY?: number;
  },
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId ?? 1 },
    button: { value: init.button ?? 0 },
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
    screenX: { value: init.screenX ?? init.clientX + 100 },
    screenY: { value: init.screenY ?? init.clientY + 80 },
  });
  return event;
}

describe("multi-window session persistence and unplugged display clamping", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("persists, deduplicates, orders primary first, and migrates off-screen windows when an external monitor is unplugged", () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), "serpent-mw-unit-"));
    tempDirs.push(tempRoot);
    const sessionPath = multiWindowSessionFilePath(tempRoot);

    writePersistedMultiWindowSession(
      sessionPath,
      [
        {
          windowSessionId: "win-ref",
          isPrimary: false,
          bounds: { x: 2400, y: 120, width: 420, height: 340 },
          maximized: false,
          alwaysOnTop: true,
          layout: {
            leftOpen: false,
            rightOpen: false,
            cardSize: 96,
          },
        },
        {
          windowSessionId: "primary",
          isPrimary: true,
          bounds: { x: 100, y: 80, width: 1280, height: 820 },
          maximized: false,
          alwaysOnTop: false,
          layout: {
            leftOpen: true,
            rightOpen: true,
            navWidth: 260,
            inspectorWidth: 300,
            cardSize: 180,
          },
        },
      ],
      { env: {} },
    );

    const loaded = readPersistedMultiWindowSession(sessionPath, { env: {} });
    expect(loaded?.windows).toHaveLength(2);

    const primaryDisplay = { x: 0, y: 0, width: 1920, height: 1040 };
    // Simulate unplugging the second display at x >= 1920
    const startupSpecs = resolveStartupWindowSpecs({
      persisted: loaded?.windows,
      displays: [primaryDisplay],
      primaryWorkArea: primaryDisplay,
      defaultBounds: { x: 80, y: 60, width: 1200, height: 800 },
    });

    expect(startupSpecs).toHaveLength(2);
    expect(startupSpecs[0]?.windowSessionId).toBe("primary");
    expect(startupSpecs[0]?.isPrimary).toBe(true);
    expect(startupSpecs[0]?.layout?.leftOpen).toBe(true);

    const migratedSecondary = startupSpecs[1]!;
    expect(migratedSecondary.windowSessionId).toBe("win-ref");
    expect(migratedSecondary.alwaysOnTop).toBe(true);
    expect(migratedSecondary.layout?.leftOpen).toBe(false);
    expect(migratedSecondary.bounds.x).toBeGreaterThanOrEqual(0);
    expect(
      migratedSecondary.bounds.x + migratedSecondary.bounds.width,
    ).toBeLessThanOrEqual(primaryDisplay.width);
  });

  it("recovers gracefully to a single primary window when multi-window-session.json is corrupt", () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), "serpent-mw-corrupt-"));
    tempDirs.push(tempRoot);
    const sessionPath = multiWindowSessionFilePath(tempRoot);
    writeFileSync(sessionPath, "{corrupt json", "utf8");

    const onError = vi.fn();
    const loaded = readPersistedMultiWindowSession(sessionPath, {
      env: {},
      onError,
    });
    expect(loaded).toBeNull();
    expect(onError).toHaveBeenCalledOnce();

    const primaryDisplay = { x: 0, y: 0, width: 1440, height: 900 };
    const specs = resolveStartupWindowSpecs({
      persisted: loaded?.windows,
      displays: [primaryDisplay],
      primaryWorkArea: primaryDisplay,
      defaultBounds: { x: 40, y: 40, width: 1200, height: 760 },
    });
    expect(specs).toHaveLength(1);
    expect(specs[0]?.windowSessionId).toBe("primary");
    expect(specs[0]?.isPrimary).toBe(true);
  });
});

describe("graded window close policy", () => {
  it("destroys secondary windows directly on all platforms and hides only the last visible window on Windows", () => {
    expect(shouldHideWindowOnClose("win32", 3)).toBe(false);
    expect(shouldHideWindowOnClose("win32", 2)).toBe(false);
    expect(shouldHideWindowOnClose("win32", 1)).toBe(true);
    expect(shouldHideWindowOnClose("darwin", 2)).toBe(false);
    expect(shouldHideWindowOnClose("darwin", 1)).toBe(false);
    expect(shouldHideWindowOnClose("linux", 2)).toBe(false);
    expect(shouldHideWindowOnClose("linux", 1)).toBe(false);
  });
});

describe("per-window tab session isolation, lossless tab detach/insert, and nav history transfer", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("isolates primary and secondary window tab sessions on the same library", () => {
    expect(workspaceTabsSessionKey("lib-1", "primary")).toBe(
      "serpent.workspace-tabs.v1.lib-1",
    );
    expect(workspaceTabsSessionKey("lib-1", "win-abc")).toBe(
      "serpent.workspace-tabs.v1.lib-1.win.win-abc",
    );

    const primaryTabs = addWorkspaceTab(createWorkspaceTabs(), {
      kind: "folder",
      folderId: "folder-a",
    });
    const secondaryTabs = addWorkspaceTab(createWorkspaceTabs(), {
      kind: "collection",
      collectionId: "col-b",
      recursive: false,
    });

    writeWorkspaceTabsSession(
      "lib-1",
      { version: 1, tabs: [...primaryTabs.tabs], activeTabId: primaryTabs.activeTabId },
      localStorage,
      "primary",
    );
    writeWorkspaceTabsSession(
      "lib-1",
      { version: 1, tabs: [...secondaryTabs.tabs], activeTabId: secondaryTabs.activeTabId },
      localStorage,
      "win-abc",
    );

    const readPrimary = readWorkspaceTabsSession("lib-1", localStorage, "primary");
    const readSecondary = readWorkspaceTabsSession("lib-1", localStorage, "win-abc");
    expect(readPrimary?.tabs[1]?.location).toMatchObject({
      kind: "folder",
      folderId: "folder-a",
    });
    expect(readSecondary?.tabs[1]?.location).toMatchObject({
      kind: "collection",
      collectionId: "col-b",
    });
  });

  it("detaches a tab activating its right neighbor (or left fallback) and inserts into target window preserving full context & history", () => {
    let source = createWorkspaceTabs();
    source = addWorkspaceTab(source, {
      kind: "folder",
      folderId: "f-mid",
    });
    const midTabId = source.activeTabId;
    source = addWorkspaceTab(source, {
      kind: "tag",
      tagId: "t-right",
    });
    const rightTabId = source.activeTabId;
    source = { ...source, activeTabId: midTabId };

    // Detaching middle active tab activates right neighbor
    const afterMidDetach = detachWorkspaceTab(source, midTabId);
    expect(afterMidDetach.detachedTab?.id).toBe(midTabId);
    expect(afterMidDetach.state.activeTabId).toBe(rightTabId);

    // Detaching rightmost active tab activates left neighbor
    const afterRightDetach = detachWorkspaceTab(afterMidDetach.state, rightTabId);
    expect(afterRightDetach.state.tabs).toHaveLength(1);
    expect(afterRightDetach.state.activeTabId).toBe(source.tabs[0]!.id);

    // Migrate navigation history entries with colliding tab ID regeneration
    const sourceHistory = createWorkspaceNavHistory();
    sourceHistory.setActiveTab(midTabId);
    sourceHistory.push({ kind: "all" });
    sourceHistory.saveCurrentViewport({
      scrollTop: 420,
      scrollProgress: 0.5,
      scrollExtent: 840,
    });
    sourceHistory.push({
      kind: "folder",
      folderId: "f-mid",
    });
    const exportedEntries = sourceHistory.extractTabEntries(midTabId);
    expect(exportedEntries).toHaveLength(2);
    expect(exportedEntries[0]?.viewport.scrollTop).toBe(420);

    const collidingTarget = createWorkspaceTabs();
    const richTab: WorkspaceTabSession = {
      ...afterMidDetach.detachedTab!,
      id: collidingTarget.tabs[0]!.id, // Force ID collision to test regeneration
      viewport: { scrollTop: 640, scrollProgress: 0.4, scrollExtent: 1600 },
      selectedAssetIds: ["asset-1", "asset-2"],
      selectedAssetId: "asset-2",
    };
    const docked = insertWorkspaceTabSession(collidingTarget, richTab, 0);
    expect(docked.tabs).toHaveLength(2);
    expect(docked.tabs[0]?.id).not.toBe(collidingTarget.tabs[0]!.id);
    expect(docked.activeTabId).toBe(docked.tabs[0]!.id);
    expect(docked.tabs[0]?.selectedAssetIds).toEqual(["asset-1", "asset-2"]);
    expect(docked.tabs[0]?.viewport.scrollTop).toBe(640);

    const targetHistory = createWorkspaceNavHistory();
    targetHistory.importTabEntries(docked.activeTabId, exportedEntries);
    expect(targetHistory.canBack).toBe(true);
    expect(targetHistory.canForward).toBe(false);
  });

  it("refuses insertion beyond MAX_WORKSPACE_TABS without mutating existing tabs", () => {
    let full = createWorkspaceTabs();
    while (full.tabs.length < MAX_WORKSPACE_TABS) {
      full = addWorkspaceTab(full);
    }
    const extra: WorkspaceTabSession = {
      ...createWorkspaceTabs().tabs[0]!,
      id: "tab-overflow",
      location: { kind: "trash", tombstoneId: null },
    };
    const result = insertWorkspaceTabSession(full, extra, 2);
    expect(result).toBe(full);
    expect(result.tabs).toHaveLength(MAX_WORKSPACE_TABS);
  });
});

describe("cross-window asset drop evaluation", () => {
  const t = ((key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key) as never;

  it("evaluates move, Ctrl/Option copy, collection add, trash, same-folder rejection, and non-container rejection", () => {
    expect(resolveCrossWindowAssetDropMode({ altKey: false, ctrlKey: true }, false)).toBe("copy");
    expect(resolveCrossWindowAssetDropMode({ altKey: true, ctrlKey: false }, true)).toBe("copy");
    expect(resolveCrossWindowAssetDropMode({ altKey: false, ctrlKey: true }, true)).toBe("move");

    const drag = resolveActiveAssetDragFacts({
      transfer: null,
      currentLibraryId: "lib-1",
      processDrag: {
        active: true,
        libraryId: "lib-1",
        sourceFolderId: "folder-a",
        assets: [
          {
            assetId: "a1",
            locationKind: "managed",
            availability: "available",
            deletedAt: null,
          },
        ],
      },
      localDragActive: false,
    })!;
    expect(drag.isCrossWindow).toBe(true);

    const baseCtx = {
      drag,
      showTrash: false,
      showTagManagement: false,
      showPluginSidebarView: false,
      activeCollectionId: null,
      activeSmartCollectionId: null,
      activeTagId: null,
      findSimilarActive: false,
      readOnly: false,
      folders: [
        {
          folderId: "folder-a",
          parentFolderId: null,
          name: "Folder A",
          relativePath: "Folder A",
          directAssetCount: 1,
          childFolderCount: 0,
        },
        {
          folderId: "folder-b",
          parentFolderId: null,
          name: "Folder B",
          relativePath: "Folder B",
          directAssetCount: 0,
          childFolderCount: 0,
        },
      ],
      linkedFolders: [],
      collections: [
        {
          collectionId: "col-1",
          parentId: null,
          name: "Lookdev",
          description: null,
          coverAssetId: null,
          position: 0,
          assetCount: 0,
          childCollectionCount: 0,
        },
      ],
      t,
    };

    // Cross-window move to different folder -> allowed
    const movePlan = evaluateCanvasAssetDrop({
      ...baseCtx,
      mode: "move",
      assetScope: "folder-b",
    });
    expect(movePlan).toMatchObject({
      allowed: true,
      kind: "move-to-folder",
      targetFolderId: "folder-b",
      assetIds: ["a1"],
    });

    // Cross-window move to same folder -> forbidden
    const sameFolderPlan = evaluateCanvasAssetDrop({
      ...baseCtx,
      mode: "move",
      assetScope: "folder-a",
    });
    expect(sameFolderPlan.allowed).toBe(false);

    // Cross-window copy to same folder -> allowed
    const copySamePlan = evaluateCanvasAssetDrop({
      ...baseCtx,
      mode: "copy",
      assetScope: "folder-a",
    });
    expect(copySamePlan).toMatchObject({
      allowed: true,
      kind: "copy-to-folder",
      targetFolderId: "folder-a",
    });

    // Collection add -> allowed
    const colPlan = evaluateCanvasAssetDrop({
      ...baseCtx,
      mode: "move",
      assetScope: "all",
      activeCollectionId: "col-1",
    });
    expect(colPlan).toMatchObject({
      allowed: true,
      kind: "add-to-collection",
      collectionId: "col-1",
    });

    // Trash -> allowed
    const trashPlan = evaluateCanvasAssetDrop({
      ...baseCtx,
      mode: "move",
      assetScope: "all",
      showTrash: true,
    });
    expect(trashPlan).toMatchObject({
      allowed: true,
      kind: "move-to-trash",
      assetIds: ["a1"],
    });

    // Smart collection / All assets non-container -> forbidden
    const nonContainerPlan = evaluateCanvasAssetDrop({
      ...baseCtx,
      mode: "move",
      assetScope: "all",
    });
    expect(nonContainerPlan.allowed).toBe(false);
  });
});

describe("WorkspaceTabs pointer tear-off, hysteresis, Esc cancel, and incoming drop slot", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("computes left/right half insertion slot indices accurately", () => {
    const rects = [
      { left: 100, width: 120 },
      { left: 220, width: 120 },
    ];
    expect(resolveWorkspaceTabDropInsertIndex(rects, 130)).toBe(0);
    expect(resolveWorkspaceTabDropInsertIndex(rects, 180)).toBe(1);
    expect(resolveWorkspaceTabDropInsertIndex(rects, 250)).toBe(1);
    expect(resolveWorkspaceTabDropInsertIndex(rects, 310)).toBe(2);
  });

  it("keeps <36px vertical jitter as in-bar reorder, activates tear-off preview >=36px with hysteresis across +24px cascaded bars, and cancels cleanly on Esc", async () => {
    const onReorder = vi.fn();
    const onCrossWindowDragUpdate = vi.fn();
    const onCrossWindowDragCancel = vi.fn();
    const onCrossWindowDrop = vi.fn();

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { initialPreference: "zh-CN", children: null },
          createElement(WorkspaceTabs, {
            tabs: [
              { id: "t1", title: "所有资产", icon: "file" },
              { id: "t2", title: "角色设定", icon: "folder" },
            ],
            activeTabId: "t2",
            onSelect: vi.fn(),
            onAdd: vi.fn(),
            onClose: vi.fn(),
            onReorder,
            onContextMenu: vi.fn(),
            onCrossWindowDragUpdate,
            onCrossWindowDragCancel,
            onCrossWindowDrop,
          }),
        ),
      );
    });

    const strip = container.querySelector(".workspace-tabs") as HTMLElement;
    const tabEls = Array.from(
      container.querySelectorAll<HTMLElement>(".workspace-tab"),
    );
    vi.spyOn(strip, "getBoundingClientRect").mockReturnValue({
      left: 80,
      top: 4,
      right: 420,
      bottom: 36,
      width: 340,
      height: 32,
      x: 80,
      y: 4,
      toJSON: () => ({}),
    });
    vi.spyOn(tabEls[0]!, "getBoundingClientRect").mockReturnValue({
      left: 90,
      top: 6,
      right: 210,
      bottom: 34,
      width: 120,
      height: 28,
      x: 90,
      y: 6,
      toJSON: () => ({}),
    });
    vi.spyOn(tabEls[1]!, "getBoundingClientRect").mockReturnValue({
      left: 214,
      top: 6,
      right: 334,
      bottom: 34,
      width: 120,
      height: 28,
      x: 214,
      y: 6,
      toJSON: () => ({}),
    });

    // Start pointer drag on t2
    await act(async () => {
      tabEls[1]!.dispatchEvent(
        makePointerEvent("pointerdown", { clientX: 260, clientY: 20 }),
      );
    });

    // Move horizontally with +20px vertical jitter (< 36px from bottom=36 -> clientY=56) -> stays in-bar reorder
    await act(async () => {
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 110, clientY: 56 }),
      );
    });
    expect(document.querySelector(".workspace-tab-tearoff-preview")).toBeNull();
    expect(onReorder).toHaveBeenCalledWith("t2", 0);
    expect(onCrossWindowDragUpdate).not.toHaveBeenCalled();

    // Drag down >= 36px below bottom=36 (clientY = 80 -> verticalOut = 44 >= 36) -> tear-off preview appears
    await act(async () => {
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 260, clientY: 80 }),
      );
    });
    expect(
      document.querySelector(".workspace-tab-tearoff-preview"),
    ).not.toBeNull();
    expect(onCrossWindowDragUpdate).toHaveBeenCalled();

    // Move up onto a +24px cascaded window's tab bar (clientY = 54, outside stripRect.bottom+4=40, verticalOut=18 < 36)
    // Hysteresis keeps tear-off active instead of cancelling!
    await act(async () => {
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 260, clientY: 54 }),
      );
    });
    expect(
      document.querySelector(".workspace-tab-tearoff-preview"),
    ).not.toBeNull();
    expect(onCrossWindowDragCancel).not.toHaveBeenCalled();

    // Physically re-enter source tab strip (clientY = 22 inside [4..36]) -> cancels preview and resumes reorder
    await act(async () => {
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 260, clientY: 22 }),
      );
    });
    expect(document.querySelector(".workspace-tab-tearoff-preview")).toBeNull();
    expect(onCrossWindowDragCancel).toHaveBeenCalledTimes(1);

    // Tear off again and press Escape -> cancels and restores initial index (1)
    await act(async () => {
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 260, clientY: 92 }),
      );
    });
    expect(
      document.querySelector(".workspace-tab-tearoff-preview"),
    ).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(document.querySelector(".workspace-tab-tearoff-preview")).toBeNull();
    expect(onCrossWindowDragCancel).toHaveBeenCalledTimes(2);
    expect(onReorder).toHaveBeenLastCalledWith("t2", 1);
    expect(onCrossWindowDrop).not.toHaveBeenCalled();
  });

  it("renders a highlighted incoming cross-window insertion slot at the hovered tab position", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { initialPreference: "en", children: null },
          createElement(WorkspaceTabs, {
            tabs: [
              { id: "t1", title: "All assets", icon: "file" },
              { id: "t2", title: "Concept", icon: "folder" },
            ],
            activeTabId: "t1",
            incomingDragHover: {
              active: true,
              title: "Incoming",
              icon: "tag",
              clientX: 160,
              clientY: 18,
              insertIndex: 1,
            },
            onSelect: vi.fn(),
            onAdd: vi.fn(),
            onClose: vi.fn(),
            onReorder: vi.fn(),
            onContextMenu: vi.fn(),
          }),
        ),
      );
    });

    const listChildren = Array.from(
      container.querySelector(".workspace-tabs-list")!.children,
    );
    expect(listChildren).toHaveLength(3);
    expect(listChildren[1]?.classList.contains("workspace-tab-drop-slot")).toBe(
      true,
    );
  });

  it("blocks cross-window tear-off and preview when canTearOff is false on a single tab", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const onCrossWindowDragUpdate = vi.fn();
    const onCrossWindowDrop = vi.fn();
    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { initialPreference: "en", children: null },
          createElement(WorkspaceTabs, {
            tabs: [{ id: "t1", title: "All assets", icon: "file" }],
            activeTabId: "t1",
            canTearOff: false,
            onSelect: vi.fn(),
            onAdd: vi.fn(),
            onClose: vi.fn(),
            onReorder: vi.fn(),
            onContextMenu: vi.fn(),
            onCrossWindowDragUpdate,
            onCrossWindowDrop,
          }),
        ),
      );
    });

    const strip = container.querySelector(".workspace-tabs") as HTMLElement;
    const tabEl = container.querySelector(".workspace-tab") as HTMLElement;
    vi.spyOn(strip, "getBoundingClientRect").mockReturnValue({
      left: 80,
      top: 4,
      right: 420,
      bottom: 36,
      width: 340,
      height: 32,
      x: 80,
      y: 4,
      toJSON: () => ({}),
    });
    vi.spyOn(tabEl, "getBoundingClientRect").mockReturnValue({
      left: 90,
      top: 6,
      right: 210,
      bottom: 34,
      width: 120,
      height: 28,
      x: 90,
      y: 6,
      toJSON: () => ({}),
    });

    await act(async () => {
      tabEl.dispatchEvent(
        makePointerEvent("pointerdown", { clientX: 140, clientY: 20 }),
      );
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 140, clientY: 96 }),
      );
      window.dispatchEvent(
        makePointerEvent("pointerup", { clientX: 140, clientY: 96 }),
      );
    });

    expect(document.querySelector(".workspace-tab-tearoff-preview")).toBeNull();
    expect(onCrossWindowDragUpdate).not.toHaveBeenCalled();
    expect(onCrossWindowDrop).not.toHaveBeenCalled();
  });

  it("activates tear-off preview when dragged horizontally >=36px past the tab strip right edge into empty topbar/search space", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const onCrossWindowDragUpdate = vi.fn();
    const onCrossWindowDragCancel = vi.fn();
    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { initialPreference: "en", children: null },
          createElement(WorkspaceTabs, {
            tabs: [
              { id: "t1", title: "All assets", icon: "file" },
              { id: "t2", title: "Concept", icon: "folder" },
            ],
            activeTabId: "t2",
            onSelect: vi.fn(),
            onAdd: vi.fn(),
            onClose: vi.fn(),
            onReorder: vi.fn(),
            onContextMenu: vi.fn(),
            onCrossWindowDragUpdate,
            onCrossWindowDragCancel,
          }),
        ),
      );
    });

    const strip = container.querySelector(".workspace-tabs") as HTMLElement;
    const tabEls = Array.from(
      container.querySelectorAll<HTMLElement>(".workspace-tab"),
    );
    vi.spyOn(strip, "getBoundingClientRect").mockReturnValue({
      left: 80,
      top: 4,
      right: 420,
      bottom: 36,
      width: 340,
      height: 32,
      x: 80,
      y: 4,
      toJSON: () => ({}),
    });
    vi.spyOn(tabEls[0]!, "getBoundingClientRect").mockReturnValue({
      left: 90,
      top: 6,
      right: 210,
      bottom: 34,
      width: 120,
      height: 28,
      x: 90,
      y: 6,
      toJSON: () => ({}),
    });
    vi.spyOn(tabEls[1]!, "getBoundingClientRect").mockReturnValue({
      left: 214,
      top: 6,
      right: 334,
      bottom: 34,
      width: 120,
      height: 28,
      x: 214,
      y: 6,
      toJSON: () => ({}),
    });

    await act(async () => {
      tabEls[1]!.dispatchEvent(
        makePointerEvent("pointerdown", { clientX: 260, clientY: 20 }),
      );
      // Drag right into empty top-bar / search region (clientX=470 -> 50px past stripRect.right=420, while clientY=20 stays inside vertical strip bounds)
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 470, clientY: 20 }),
      );
    });

    expect(
      document.querySelector(".workspace-tab-tearoff-preview"),
    ).not.toBeNull();
    expect(onCrossWindowDragUpdate).toHaveBeenCalled();

    // Drag back inside tab strip (clientX=280, clientY=20) -> re-docks cleanly
    await act(async () => {
      window.dispatchEvent(
        makePointerEvent("pointermove", { clientX: 280, clientY: 20 }),
      );
    });
    expect(document.querySelector(".workspace-tab-tearoff-preview")).toBeNull();
    expect(onCrossWindowDragCancel).toHaveBeenCalledTimes(1);
  });
});
