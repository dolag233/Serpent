import { describe, expect, it, vi } from "vitest";

import {
  NARROW_SIDEBAR_THRESHOLD_PX,
  computeDragAutoScrollDelta,
  computeNavRowIndentPx,
  createSpringLoadedExpandController,
  isNarrowSidebarWidth,
} from "../../src/renderer/sidebar-layout-metrics";
import {
  DEFAULT_NAV_TREE_PREFERENCES,
  getCollapsedSectionsForLibrary,
  withSectionCollapsedForLibrary,
} from "../../src/renderer/nav-tree-preferences";
import {
  changeInlineSmartCollectionEditValue,
  resolveInlineSmartCollectionEditCommit,
  startInlineSmartCollectionCreate,
  startInlineSmartCollectionRename,
} from "../../src/renderer/inline-smart-collection-edit";
import { sidebarCommandDefinitions } from "../../src/renderer/commands/sidebar-commands";
import { resolveLibrarySyncIndicator } from "../../src/renderer/LibrarySwitcher";
import { computeCanvasToolbarOverflow } from "../../src/renderer/CanvasToolbarControls";
import {
  MAX_CLOSED_WORKSPACE_TABS,
  createWorkspaceTabs,
  popClosedWorkspaceTab,
  pushClosedWorkspaceTab,
  reopenWorkspaceTab,
} from "../../src/renderer/workspace-tabs";
import {
  isFocusIndependentTabCommand,
  resolveTabIndexForShortcut,
} from "../../src/renderer/use-workspace-tab-shortcuts";
import {
  createToastNotifications,
  isUndoProtectedToast,
} from "../../src/renderer/toast-notifications";
import { summarizeBackgroundJobsBanner } from "../../src/renderer/UnifiedJobsProgressBanner";
import { zhCN } from "../../src/renderer/i18n/catalogs/zh-CN";
import { en } from "../../src/renderer/i18n/catalogs/en";

describe("Module F: Left Sidebar layout metrics, drag auto-scroll & spring-loaded expand", () => {
  it("flags sidebar widths below 224px as narrow", () => {
    expect(NARROW_SIDEBAR_THRESHOLD_PX).toBe(224);
    expect(isNarrowSidebarWidth(223)).toBe(true);
    expect(isNarrowSidebarWidth(190)).toBe(true);
    expect(isNarrowSidebarWidth(224)).toBe(false);
    expect(isNarrowSidebarWidth(260)).toBe(false);
  });

  it("clamps deep-nesting indentation so labels are not crushed in narrow sidebars", () => {
    const shallowNarrow = computeNavRowIndentPx(1, 200);
    const deepNarrow = computeNavRowIndentPx(12, 200);
    const deeperNarrow = computeNavRowIndentPx(20, 200);
    expect(deepNarrow).toBeGreaterThan(shallowNarrow);
    expect(deeperNarrow).toBe(deepNarrow);
    expect(deepNarrow).toBeLessThanOrEqual(72);

    const deepNormal = computeNavRowIndentPx(12, 280);
    expect(deepNormal).toBeGreaterThan(deepNarrow);
  });

  it("computes edge auto-scroll deltas near top and bottom of scrollable tree", () => {
    // containerTop = 100, containerHeight = 400 (bottom = 500)
    expect(computeDragAutoScrollDelta(104, 100, 400)).toBeLessThan(0);
    expect(computeDragAutoScrollDelta(496, 100, 400)).toBeGreaterThan(0);
    expect(computeDragAutoScrollDelta(300, 100, 400)).toBe(0);
  });

  it("auto-expands collapsed parent after hover delay and re-collapses on cancel or outside drop", () => {
    vi.useFakeTimers();
    try {
      const expanded: string[] = [];
      const collapsed: string[] = [];
      const controller = createSpringLoadedExpandController({
        delayMs: 550,
        onExpand: (id) => expanded.push(id),
        onCollapseMany: (ids) => collapsed.push(...ids),
      });

      controller.onDragOverFolder("folder-a", true, true);
      vi.advanceTimersByTime(549);
      expect(expanded).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(expanded).toEqual(["folder-a"]);

      // Drop outside folder-a -> auto-recollapses folder-a
      controller.onDrop("folder-b", new Set(["folder-b"]));
      expect(collapsed).toEqual(["folder-a"]);

      // Re-hover and drop inside folder-a -> stays expanded
      controller.onDragOverFolder("folder-a", true, true);
      vi.advanceTimersByTime(550);
      controller.onDrop("child-1", new Set(["folder-a", "child-1"]));
      expect(collapsed).toEqual(["folder-a"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Module F: Per-library collapsible sidebar sections", () => {
  it("persists collapsed section headers per library independently", () => {
    let prefs = DEFAULT_NAV_TREE_PREFERENCES;
    expect(getCollapsedSectionsForLibrary(prefs, "lib-a").size).toBe(0);

    prefs = withSectionCollapsedForLibrary(prefs, "lib-a", "folders", true);
    prefs = withSectionCollapsedForLibrary(prefs, "lib-b", "smart-collections", true);

    expect([...getCollapsedSectionsForLibrary(prefs, "lib-a")]).toEqual(["folders"]);
    expect([...getCollapsedSectionsForLibrary(prefs, "lib-b")]).toEqual([
      "smart-collections",
    ]);

    prefs = withSectionCollapsedForLibrary(prefs, "lib-a", "folders", false);
    expect(getCollapsedSectionsForLibrary(prefs, "lib-a").size).toBe(0);
  });
});

describe("Module F: Smart collection unified inline F2 rename & linked folder menu", () => {
  it("supports inline smart collection create and rename state transitions", () => {
    const createState = startInlineSmartCollectionCreate("新智能合集");
    expect(createState.kind).toBe("create");
    const editedCreate = changeInlineSmartCollectionEditValue(createState, "  精选  ");
    expect(resolveInlineSmartCollectionEditCommit(editedCreate)).toEqual({
      action: "submit",
      name: "精选",
    });

    const renameState = startInlineSmartCollectionRename("sc-1", "旧名称");
    expect(renameState.kind).toBe("rename");
    if (renameState.kind === "rename") {
      expect(renameState.collectionId).toBe("sc-1");
    }
    const editedRename = changeInlineSmartCollectionEditValue(renameState, "新名称");
    expect(resolveInlineSmartCollectionEditCommit(editedRename)).toEqual({
      action: "submit",
      name: "新名称",
    });
  });

  it("exposes folder.convert-to-regular in normal right-click menu on linked roots and F2 on smart collection rename", () => {
    const convertCmd = sidebarCommandDefinitions.find(
      (def) => def.id === "folder.convert-to-regular",
    );
    expect(convertCmd).toBeDefined();

    const smartRename = sidebarCommandDefinitions.find(
      (def) => def.id === "smart-collection.rename",
    );
    expect(smartRename?.shortcut).toEqual({ mac: { key: "F2", label: "F2" }, windows: { key: "F2", label: "F2" } });
  });
});

describe("Module F: Library switcher 3-state WebDAV sync indicator", () => {
  it("maps syncing, pending, failed, and none states cleanly", () => {
    expect(resolveLibrarySyncIndicator("none")).toBeNull();
    expect(resolveLibrarySyncIndicator("syncing")?.spinning).toBe(true);
    expect(resolveLibrarySyncIndicator("pending")?.icon).toBe("clock");
    expect(resolveLibrarySyncIndicator("failed")?.icon).toBe("warning");
  });
});

describe("Module F: Narrow window (1024px) browse toolbar responsive overflow", () => {
  it("folds secondary browse toolbar controls progressively as container shrinks", () => {
    expect(computeCanvasToolbarOverflow(900)).toEqual([]);
    expect(computeCanvasToolbarOverflow(620)).toEqual([]);
    const medium = computeCanvasToolbarOverflow(540);
    expect(medium).toEqual(["dimensions", "captionAlign"]);

    const narrow = computeCanvasToolbarOverflow(470);
    expect(narrow).toEqual(["date", "dimensions", "captionAlign"]);

    const tight = computeCanvasToolbarOverflow(360);
    expect(tight).toEqual(["name", "size", "date", "dimensions", "captionAlign"]);
  });
});

describe("Module F: Closed-tab history stack & focus-independent tab shortcuts", () => {
  it("pushes, caps at 20, pops, and reopens closed tabs", () => {
    const initial = createWorkspaceTabs();
    let stack = [] as ReturnType<typeof pushClosedWorkspaceTab>;

    for (let i = 0; i < MAX_CLOSED_WORKSPACE_TABS + 5; i++) {
      stack = pushClosedWorkspaceTab(
        stack,
        {
          ...initial.tabs[0]!,
          id: `tab-${i}`,
          cachedTitle: `Tab ${i}`,
        },
        i,
      );
    }
    expect(stack.length).toBe(MAX_CLOSED_WORKSPACE_TABS);

    const { record, stack: rest } = popClosedWorkspaceTab(stack);
    expect(record?.cachedTitle).toBe(`Tab ${MAX_CLOSED_WORKSPACE_TABS + 4}`);
    expect(rest.length).toBe(MAX_CLOSED_WORKSPACE_TABS - 1);

    const reopened = reopenWorkspaceTab(initial, record!);
    expect(reopened.tabs.length).toBe(2);
    expect(reopened.activeTabId).toBe(reopened.tabs[1]!.id);
    expect(reopened.tabs[1]!.cachedTitle).toBe(record!.cachedTitle);
  });

  it("resolves 0-based Ctrl+1..9 tab indices with Ctrl+9 (index 8) jumping to the last tab", () => {
    expect(resolveTabIndexForShortcut(0, 5)).toBe(0);
    expect(resolveTabIndexForShortcut(2, 5)).toBe(2);
    expect(resolveTabIndexForShortcut(8, 5)).toBe(4);
    expect(resolveTabIndexForShortcut(6, 5)).toBe(4);
    expect(resolveTabIndexForShortcut(0, 0)).toBe(-1);
    expect(isFocusIndependentTabCommand("next")).toBe(true);
    expect(isFocusIndependentTabCommand("prev")).toBe(true);
    expect(isFocusIndependentTabCommand("reopen")).toBe(true);
    expect(isFocusIndependentTabCommand({ kind: "index", index: 0 })).toBe(true);
  });
});

describe("Module F: Global toast undo protection & actionable buttons", () => {
  it("preserves active undo toasts across routine notices and setNotice(null)", () => {
    const store = createToastNotifications();
    const onUndo = vi.fn();

    store.setNotice("已删除合集「素材」", { onUndo });
    expect(store.getSnapshot().renderedStack.length).toBe(1);
    expect(isUndoProtectedToast(store.getSnapshot().renderedStack[0]!)).toBe(true);

    // Routine setNotice(null) must not evict the active undo toast
    store.setNotice(null);
    expect(store.getSnapshot().renderedStack.length).toBe(1);

    // Flooding 6 routine toasts must not evict the undo toast
    for (let i = 0; i < 6; i++) {
      store.setNotice(`Routine ${i}`);
    }
    const snap = store.getSnapshot();
    const activeItems = snap.renderedStack.filter((item) => !snap.closingIds.includes(item.id));
    expect(activeItems.some((item) => item.text === "已删除合集「素材」")).toBe(true);
    expect(activeItems.filter((item) => !isUndoProtectedToast(item)).length).toBeLessThanOrEqual(4);
  });

  it("retains primary and secondary actionable buttons on error/completion toasts", () => {
    const store = createToastNotifications();
    const onDetails = vi.fn();
    const onRetry = vi.fn();

    store.setError("AI 分析失败", {
      action: { label: "查看详情", onAction: onDetails },
      secondaryAction: { label: "重试", onAction: onRetry },
    });

    const toast = store.getSnapshot().renderedStack[0]!;
    expect(toast.action?.label).toBe("查看详情");
    expect(toast.secondaryAction?.label).toBe("重试");
    toast.action?.onAction();
    toast.secondaryAction?.onAction();
    expect(onDetails).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("Module F: Multi-job top progress banner folding", () => {
  it("folds multiple running background jobs and aggregates progress", () => {
    const onStop = vi.fn();
    const summary = summarizeBackgroundJobsBanner([
      { id: "import:1", category: "import", title: "导入素材", progress: 0.5, status: "running", onStop },
      { id: "ai:1", category: "ai", title: "AI 分析", progress: 0.25, status: "running" },
      { id: "sync:1", category: "sync", title: "同步中", progress: 0.75, status: "running" },
    ]);
    expect(summary.count).toBe(3);
    expect(summary.isFolded).toBe(true);
    expect(summary.primaryJob?.id).toBe("import:1");
    expect(summary.combinedProgress).toBeCloseTo(0.5, 5);
    expect(summary.hasStoppable).toBe(true);
  });
});

describe("Module F: Chinese & English i18n copy alignment", () => {
  it("never uses 「托管文件夹」 and removes stale Shift+右键 hint", () => {
    const serializedZh = JSON.stringify(zhCN);
    expect(serializedZh).not.toContain("托管文件夹");
    expect(zhCN.nav.emptyManagedOrLinked).toContain("普通");
    expect(zhCN.nav.linkedFolderHint).not.toContain("Shift+右键");
    expect(zhCN.command.folder.convertToRegular).toBe("转换为普通文件夹…");
    expect(zhCN.command.folder.removeLinkedFolder).toContain("保留硬盘原文件");
    expect(en.command.folder.convertToRegular).toBe("Convert to regular folder…");
    expect(en.command.folder.removeLinkedFolder).toContain("keep disk files");
  });
});
