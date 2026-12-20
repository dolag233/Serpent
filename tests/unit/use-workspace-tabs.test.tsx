// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useWorkspaceTabsController,
  type UseWorkspaceTabsControllerOptions,
} from "../../src/renderer/use-workspace-tabs";
import { createDefaultWorkspaceTabBrowseState } from "../../src/renderer/workspace-tabs";
import type { WorkspaceRenderSnapshot } from "../../src/renderer/workspace-render-snapshot-cache";

describe("useWorkspaceTabsController", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("serializes rapid transitions and invalidates queued restores when the library resets", async () => {
    let releaseFirstRestore: (() => void) | undefined;
    const firstRestoreGate = new Promise<void>((resolve) => {
      releaseFirstRestore = resolve;
    });
    const restoreStates: boolean[] = [];
    const restoreTab = vi.fn<UseWorkspaceTabsControllerOptions["restoreTab"]>(
      async (_tab, isCurrent) => {
        if (restoreTab.mock.calls.length === 1) await firstRestoreGate;
        restoreStates.push(isCurrent());
      },
    );
    const captureContext = vi.fn(() => ({
      viewport: {
        scrollTop: 0,
        scrollProgress: 0,
        scrollExtent: 0,
      },
      selectedAssetIds: [],
      selectedAssetId: null,
      browseState: createDefaultWorkspaceTabBrowseState(),
      cachedTitle: "All assets",
      renderSnapshot: null,
    }));
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;

    function Host() {
      controller = useWorkspaceTabsController({
        captureContext,
        restoreTab,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<Host />);
    });

    let firstAdd: Promise<void> | undefined;
    let queuedAdd: Promise<void> | undefined;
    await act(async () => {
      firstAdd = controller?.addTab();
      await Promise.resolve();
    });
    expect(restoreTab).toHaveBeenCalledTimes(1);

    await act(async () => {
      queuedAdd = controller?.addTab();
      controller?.resetTabs();
      releaseFirstRestore?.();
      await Promise.all([firstAdd, queuedAdd]);
    });

    expect(restoreTab).toHaveBeenCalledTimes(1);
    expect(restoreStates).toEqual([false]);
    expect(controller?.state.tabs).toHaveLength(1);
    expect(controller?.state.tabs[0]?.location).toEqual({ kind: "all" });
    expect(captureContext).toHaveBeenCalledTimes(1);
  });

  it("seeds a new tab with a caller-provided location sequence (open asset in new tab)", async () => {
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    const restoredLocations: unknown[] = [];
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => ({
          viewport: { scrollTop: 0, scrollProgress: 0, scrollExtent: 0 },
          selectedAssetIds: [],
          selectedAssetId: null,
          browseState: createDefaultWorkspaceTabBrowseState(),
          cachedTitle: "All assets",
          renderSnapshot: null,
        }),
        restoreTab: async (tab) => {
          restoredLocations.push(tab.location);
        },
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));

    await act(async () => controller?.addTab({
      locations: [
        { kind: "folder", folderId: "folder-1" },
        { kind: "preview", assetId: "asset-1" },
      ],
    }));

    // The new tab's cached location is the last entry (the preview) and the
    // shared history cursor sits on it, so Back lands on the browse scope.
    const newTab = controller!.state.tabs.find((tab) => tab.id === controller!.state.activeTabId)!;
    expect(newTab.location).toEqual({ kind: "preview", assetId: "asset-1" });
    expect(controller!.historyRef.current.current).toEqual({ kind: "preview", assetId: "asset-1" });
    expect(controller!.historyRef.current.canBack).toBe(true);
    expect(restoredLocations.at(-1)).toEqual({ kind: "preview", assetId: "asset-1" });
  });

  it("copies the active tab's filters, search, sort and scroll viewport into a new tab", async () => {
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    const inheritedBrowseState = createDefaultWorkspaceTabBrowseState("modified_at", "desc");
    inheritedBrowseState.searchValue = "cat";
    inheritedBrowseState.filters.formatFilter = ".mp4";
    const inheritedViewport = { scrollTop: 120, scrollProgress: 0.25, scrollExtent: 480 };
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => ({
          viewport: { ...inheritedViewport },
          selectedAssetIds: [],
          selectedAssetId: null,
          browseState: inheritedBrowseState,
          cachedTitle: "All assets",
          renderSnapshot: null,
        }),
        restoreTab: async () => undefined,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));
    const originalTabId = controller!.state.activeTabId;

    await act(async () => controller?.addTab({
      locations: [
        { kind: "folder", folderId: "folder-1" },
        { kind: "preview", assetId: "asset-1" },
      ],
      inheritActiveContext: true,
    }));

    const originalTab = controller!.state.tabs.find((tab) => tab.id === originalTabId)!;
    const newTab = controller!.state.tabs.find((tab) => tab.id === controller!.state.activeTabId)!;
    expect(newTab.id).not.toBe(originalTab.id);
    expect(newTab.browseState).toEqual(inheritedBrowseState);
    expect(newTab.browseState).not.toBe(originalTab.browseState);
    expect(newTab.browseState?.filters).not.toBe(originalTab.browseState?.filters);
    expect(newTab.viewport).toEqual(inheritedViewport);
    // The backing browse entry carries the inherited scroll so Back lands on
    // the same grid offset inside the new tab.
    expect(controller!.historyRef.current.peek(-1)).toEqual({
      kind: "folder",
      folderId: "folder-1",
    });
    expect(controller!.historyRef.current.peekViewport(-1)).toEqual(inheritedViewport);
  });

  it("keeps active navigation current when only inactive tabs are closed", async () => {
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => ({
          viewport: { scrollTop: 0, scrollProgress: 0, scrollExtent: 0 },
          selectedAssetIds: [],
          selectedAssetId: null,
          browseState: createDefaultWorkspaceTabBrowseState(),
          cachedTitle: "All assets",
          renderSnapshot: null,
        }),
        restoreTab: async () => undefined,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));
    const originalTabId = controller!.state.activeTabId;
    await act(async () => controller?.addTab());
    const activeTabId = controller!.state.activeTabId;
    const activeNavigation = controller!.beginNavigation("none");

    await act(async () => controller?.closeTab(originalTabId));
    expect(controller!.isNavigationCurrent(activeNavigation)).toBe(true);

    await act(async () => controller?.closeOtherTabs(activeTabId));
    expect(controller!.isNavigationCurrent(activeNavigation)).toBe(true);
    expect(controller!.state.tabs.map((tab) => tab.id)).toEqual([activeTabId]);
  });

  it("preserves the cached tab context when a history replay makes capture unsafe", async () => {
    let pauseCapture = false;
    const cachedSnapshot: WorkspaceRenderSnapshot = {
      kind: "browse",
      location: { kind: "all" },
      items: [],
      layout: [],
      virtualLayout: null,
      total: 0,
      snippets: [],
      pageDescriptor: {
        sessionId: null,
        offset: 0,
        pageSize: 40,
        scopeKey: "all",
        queryKey: null,
      },
    };
    const captureContext = vi.fn<UseWorkspaceTabsControllerOptions["captureContext"]>(
      () => pauseCapture
        ? null
        : {
            viewport: { scrollTop: 0, scrollProgress: 0, scrollExtent: 0 },
            selectedAssetIds: [],
            selectedAssetId: null,
            browseState: createDefaultWorkspaceTabBrowseState(),
            cachedTitle: "All assets",
            renderSnapshot: cachedSnapshot,
          },
    );
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext,
        restoreTab: async () => undefined,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));
    await act(async () => controller?.activateRenderSnapshotLibrary("test-library"));
    await act(async () => controller?.addTab());
    await act(async () => controller?.addTab());
    const secondTabId = controller!.state.tabs[1]!.id;
    const thirdTabId = controller!.state.tabs[2]!.id;
    await act(async () => controller?.selectTab(secondTabId));
    expect(controller!.getRenderSnapshot(secondTabId)).not.toBeNull();

    pauseCapture = true;
    await act(async () => controller?.selectTab(thirdTabId));

    expect(controller!.state.activeTabId).toBe(thirdTabId);
    expect(controller!.getRenderSnapshot(secondTabId)).not.toBeNull();
  });

  it("invalidates the old tab request and navigates when the active tab closes", async () => {
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => ({
          viewport: { scrollTop: 0, scrollProgress: 0, scrollExtent: 0 },
          selectedAssetIds: [],
          selectedAssetId: null,
          browseState: createDefaultWorkspaceTabBrowseState(),
          cachedTitle: "All assets",
          renderSnapshot: null,
        }),
        restoreTab: async () => undefined,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));
    const firstTabId = controller!.state.activeTabId;
    await act(async () => controller?.addTab());
    const closedTabId = controller!.state.activeTabId;
    const oldRequest = controller!.beginNavigation("push");

    await act(async () => controller?.closeTab(closedTabId));

    expect(controller!.state.activeTabId).toBe(firstTabId);
    expect(controller!.isNavigationCurrent(oldRequest)).toBe(false);
  });

  it("reorders tabs without changing identity, and never persists a teardown", async () => {
    const persistTabs = vi.fn();
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => null,
        restoreTab: async () => undefined,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));
    await act(async () => controller?.addTab());
    await act(async () => controller?.addTab());
    const [first, second, third] = controller!.state.tabs.map((tab) => tab.id);
    const activeTabId = controller!.state.activeTabId;
    persistTabs.mockClear();

    await act(async () => controller?.moveTab(third!, 0));

    expect(controller!.state.tabs.map((tab) => tab.id)).toEqual([
      third,
      first,
      second,
    ]);
    expect(controller!.state.activeTabId).toBe(activeTabId);
    expect(persistTabs).toHaveBeenCalledTimes(1);

    persistTabs.mockClear();
    await act(async () => controller?.resetTabs());
    expect(persistTabs).not.toHaveBeenCalled();
  });

  it("rebuilds a saved strip and keeps the saved active tab", async () => {
    const persistTabs = vi.fn();
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => null,
        restoreTab: async () => undefined,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));

    await act(async () =>
      controller?.restoreTabs({
        version: 1,
        activeTabId: "tab-b",
        tabs: [
          { id: "tab-a", location: { kind: "folder", folderId: "folder-1" } },
          { id: "tab-b", location: { kind: "all" } },
          { id: "tab-c", location: { kind: "trash", tombstoneId: null } },
        ],
      })
    );

    expect(controller!.state.tabs.map((tab) => tab.id)).toEqual([
      "tab-a",
      "tab-b",
      "tab-c",
    ]);
    expect(controller!.state.activeTabId).toBe("tab-b");
    expect(controller!.state.tabs[0]?.location).toEqual({
      kind: "folder",
      folderId: "folder-1",
    });
    // The shared timeline is seeded for the active tab (all → no Back yet).
    expect(controller!.historyRef.current.currentTabId).toBe("tab-b");
    expect(controller!.historyRef.current.current).toEqual({ kind: "all" });
    expect(controller!.historyRef.current.canBack).toBe(false);
    // The startup restore writes the session itself, against the library id it
    // holds; the render-bound persist hook would still see the previous library.
    expect(persistTabs).not.toHaveBeenCalled();
  });

  it("records tab switches on the shared timeline so Back can cross tabs", async () => {
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => null,
        restoreTab: async () => undefined,
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));

    const firstTabId = controller!.state.activeTabId;
    expect(controller!.historyRef.current.canBack).toBe(false);

    // Opening a new tab shows its (root) view → a shared history step.
    await act(async () => {
      await controller!.addTab();
    });
    const secondTabId = controller!.state.activeTabId;
    expect(secondTabId).not.toBe(firstTabId);
    expect(controller!.historyRef.current.canBack).toBe(true);
    expect(controller!.historyRef.current.currentTabId).toBe(secondTabId);

    // Switching back to the first tab is another step.
    await act(async () => {
      await controller!.selectTab(firstTabId);
    });
    expect(controller!.historyRef.current.currentTabId).toBe(firstTabId);
    expect(controller!.historyRef.current.canBack).toBe(true);

    // Back crosses the tab switch: the entry now belongs to the second tab.
    expect(controller!.historyRef.current.back()).toEqual({ kind: "all" });
    expect(controller!.historyRef.current.currentTabId).toBe(secondTabId);

    // Closing the second tab drops its steps from the timeline.
    await act(async () => {
      await controller!.closeTab(secondTabId);
    });
    expect(controller!.state.tabs.map((tab) => tab.id)).toEqual([firstTabId]);
    expect(controller!.historyRef.current.currentTabId).toBe(firstTabId);
    expect(controller!.historyRef.current.canBack).toBe(false);
  });

  it("keeps distinct preview locations across three tabs during switches and guards against stale history cursors (issue #105)", async () => {
    let signalSecondRestoreEntered: (() => void) | undefined;
    const secondRestoreEntered = new Promise<void>((resolve) => {
      signalSecondRestoreEntered = resolve;
    });
    let releaseSecondRestore: (() => void) | undefined;
    const secondRestoreGate = new Promise<void>((resolve) => {
      releaseSecondRestore = resolve;
    });
    let restoreCalls = 0;
    let controller: ReturnType<typeof useWorkspaceTabsController> | undefined;
    function Host() {
      controller = useWorkspaceTabsController({
        captureContext: () => ({
          viewport: { scrollTop: 0, scrollProgress: 0, scrollExtent: 0 },
          selectedAssetIds: [],
          selectedAssetId: null,
          browseState: createDefaultWorkspaceTabBrowseState(),
          cachedTitle: "preview",
          renderSnapshot: null,
        }),
        restoreTab: async (tab) => {
          restoreCalls += 1;
          if (restoreCalls === 2) {
            signalSecondRestoreEntered?.();
            await secondRestoreGate;
          }
          expect(tab.location.kind).toBe("preview");
        },
        restoreAll: async () => undefined,
        beginTransition: () => () => true,
        getDefaultBrowseState: createDefaultWorkspaceTabBrowseState,
        onHistoryChanged: () => undefined,
        persistTabs: () => undefined,
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<Host />));

    await act(async () => {
      await controller!.restoreTabs({
        version: 1,
        activeTabId: "tab-3",
        tabs: [
          { id: "tab-1", location: { kind: "preview", assetId: "img-1" } },
          { id: "tab-2", location: { kind: "preview", assetId: "img-2" } },
          { id: "tab-3", location: { kind: "preview", assetId: "img-3" } },
        ],
      });
    });

    // Switch tab-3 -> tab-1 normally.
    await act(async () => {
      await controller!.selectTab("tab-1");
    });
    expect(controller!.state.tabs.map((tab) => tab.location)).toEqual([
      { kind: "preview", assetId: "img-1" },
      { kind: "preview", assetId: "img-2" },
      { kind: "preview", assetId: "img-3" },
    ]);

    // Switch tab-1 -> tab-2, then simulate an accidental stale cursor pointing back
    // to tab-1 while tab-2 is active and the user clicks tab-3.
    await act(async () => {
      const selectTab2Promise = controller!.selectTab("tab-2");
      await secondRestoreEntered;
      // Even if a stale history cursor pointed back at tab-1 (as in the old bug),
      // saveActiveContext for tab-2 must never overwrite tab-2's preview location with img-1.
      controller!.historyRef.current.dismissCurrent();
      releaseSecondRestore?.();
      await selectTab2Promise;
      await controller!.selectTab("tab-3");
    });

    expect(controller!.state.activeTabId).toBe("tab-3");
    expect(controller!.state.tabs.map((tab) => tab.location)).toEqual([
      { kind: "preview", assetId: "img-1" },
      { kind: "preview", assetId: "img-2" },
      { kind: "preview", assetId: "img-3" },
    ]);
  });
});
