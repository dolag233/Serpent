// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  NavigationSidebar,
  type NavigationSidebarProps,
} from "../../src/renderer/NavigationSidebar";
import {
  LINKED_FOLDER_REORDER_DRAG_TYPE,
  MANAGED_FOLDERS_DRAG_TYPE,
} from "../../src/renderer/folder-drag-drop";
import { LocaleProvider } from "../../src/renderer/i18n";
import { NAV_TREE_PREF_KEY } from "../../src/renderer/nav-tree-preferences";
import { NavigationSidebarBoundary } from "../../src/renderer/navigation-sidebar-boundary";
import {
  collectionCustomOrderKey,
  customOrderKey,
  folderCustomOrderKey,
} from "../../src/renderer/folder-custom-order";
import { FOLDER_SORT_PREF_KEY } from "../../src/renderer/folder-sort-preferences";
import { changePins, quickDragType, toggleQuickOption } from "../../src/renderer/quick-access";

function createDragTransfer(
  types: string[],
  files: File[] = [],
  effectAllowed: DataTransfer['effectAllowed'] = 'all',
): DataTransfer {
  return {
    types,
    dropEffect: "none",
    effectAllowed,
    files,
    getData: () => "",
    setData: () => undefined,
  } as unknown as DataTransfer;
}

function createFolderDragTransfer(folderIds: string[]): DataTransfer {
  return {
    types: [MANAGED_FOLDERS_DRAG_TYPE],
    dropEffect: "none",
    effectAllowed: "all",
    files: [],
    getData: (type: string) =>
      type === MANAGED_FOLDERS_DRAG_TYPE ? JSON.stringify(folderIds) : "",
    setData: () => undefined,
  } as unknown as DataTransfer;
}

function createLinkedReorderTransfer(folderIds: string[]): DataTransfer {
  return {
    types: [LINKED_FOLDER_REORDER_DRAG_TYPE],
    dropEffect: "none",
    effectAllowed: "all",
    files: [],
    getData: (type: string) =>
      type === LINKED_FOLDER_REORDER_DRAG_TYPE ? JSON.stringify(folderIds) : "",
    setData: () => undefined,
  } as unknown as DataTransfer;
}

function dispatchDragEvent(
  element: Element,
  type: "dragenter" | "dragover" | "dragstart",
  dataTransfer: DataTransfer,
  clientY = 0,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  Object.defineProperty(event, "clientY", { value: clientY });
  element.dispatchEvent(event);
  return event;
}

/** happy-dom reports a zero-size row; custom-order drops need a real band. */
function setRowRect(element: Element, top = 100, height = 22): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      top,
      bottom: top + height,
      height,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: top,
      toJSON: () => ({}),
    }),
  });
}

function dispatchDropEvent(
  element: Element,
  dataTransfer: DataTransfer,
): Event {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  element.dispatchEvent(event);
  return event;
}

function createNavigationProps(
  overrides: Partial<NavigationSidebarProps> = {},
): NavigationSidebarProps {
  const noop = vi.fn();
  return {
    library: {
      libraryId: "library-1",
      displayName: "Demo",
      displayPath: "/temporary/demo",
    },
    assetScope: "root",
    showTrash: false,
    showTagManagement: false,
    activeTagId: null,
    activeCollectionId: null,
    activeSmartCollectionId: null,
    showIgnoredItems: false,
    onToggleShowIgnoredItems: noop,
    allAssetCount: 7,
    rootAssetCount: 2,
    trashedAssetCount: 0,
    folders: [],
    collections: [],
    collectionTree: new Map(),
    smartCollections: [],
    linkedFolders: [],
    showCollectionInput: false,
    collectionInputValue: "",
    newCollectionParentId: null,
    inlineCollectionRename: null,
    draggedCollectionId: null,
    onSetDraggedCollectionId: noop,
    onChooseAllAssets: noop,
    onEnterTrash: noop,
    onEnterTagManagement: noop,
    onChooseFolder: noop,
    onChooseCollection: noop,
    onChooseSmartCollection: noop,
    onExternalDragOver: noop,
    onExternalDrop: noop,
    onAssetsDroppedOnFolder: noop,
    onFoldersDroppedOnFolder: noop,
    selectedFolderIds: [],
    onToggleFolderSelection: noop,
    onAssetsDroppedOnTrash: noop,
    onFoldersDroppedOnTrash: noop,
    onAssetsDroppedOnCollection: noop,
    onImportFolderAsLinked: noop,
    onRelinkFolder: noop,
    onConvertLinkedDialog: noop,
    onAddCollection: noop,
    onSetShowCollectionInput: noop,
    onSetCollectionInputValue: noop,
    onSetNewCollectionParentId: noop,
    onCollectionInputCommit: noop,
    onInlineCollectionRenameChange: noop,
    onInlineCollectionRenameCommit: noop,
    onInlineCollectionRenameCancel: noop,
    onAddFolder: noop,
    onAddSmartCollection: noop,
    inlineFolderEdit: null,
    onInlineFolderEditChange: noop,
    onInlineFolderEditCommit: noop,
    onInlineFolderEditCancel: noop,
    inlineSmartCollectionEdit: null,
    onInlineSmartCollectionEditChange: noop,
    onInlineSmartCollectionEditCommit: noop,
    onInlineSmartCollectionEditCancel: noop,
    onOpenContextMenu: noop,
    onNestCollection: noop,
    onMoveCollectionToRoot: noop,
    onImportDroppedFiles: noop,
    onCopyManagedToLinked: noop,
    ...overrides,
  };
}

describe("NavigationSidebar committed event boundary", () => {
  let root: Root;
  let host: HTMLDivElement;
  async function render(props: NavigationSidebarProps) {
    await act(async () => root.render(createElement(LocaleProvider,
      { children: null, initialPreference: "zh-CN" },
      createElement(NavigationSidebarBoundary, props))));
  }
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    localStorage.removeItem(NAV_TREE_PREF_KEY);
  });
  function mount() {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  it("dispatches a real folder click through a replacement callback", async () => {
    mount();
    const oldChoose = vi.fn();
    const newChoose = vi.fn();
    const base = createNavigationProps({ folders: [{
      folderId: "folder-alpha", parentFolderId: null, name: "Alpha", relativePath: "Alpha",
      directAssetCount: 1, childFolderCount: 0,
    }] });
    await render({ ...base, onChooseFolder: oldChoose });
    await render({ ...base, onChooseFolder: newChoose });
    await act(async () => host.querySelector<HTMLButtonElement>('[data-nav-folder-id="folder-alpha"]')!.click());
    expect(newChoose).toHaveBeenCalledExactlyOnceWith("folder-alpha");
    expect(oldChoose).not.toHaveBeenCalled();
  });
  it("does not deliver a delayed real trash drop after switching away and back", async () => {
    mount();
    let resolveIds!: (ids: string[]) => void;
    const ids = new Promise<string[]>(resolve => { resolveIds = resolve; });
    const oldTrash = vi.fn();
    const currentTrash = vi.fn();
    const base = createNavigationProps({
      isInternalAssetDrag: () => true,
      onResolveManagedAssetDrop: () => ids,
      onAssetsDroppedOnTrash: oldTrash,
    });
    await render(base);
    const trash = [...host.querySelectorAll<HTMLButtonElement>(".nav-row")]
      .find(row => row.textContent?.includes("回收站"))!;
    const files = [new File(["fixture"], "fixture.png", { type: "image/png" })];
    await act(async () => { dispatchDropEvent(trash, createDragTransfer(["Files"], files)); });
    await render({ ...base, library: { ...base.library!, libraryId: "library-beta" } });
    await render({ ...base, onAssetsDroppedOnTrash: currentTrash });
    await act(async () => { resolveIds(["asset-alpha"]); await ids; });
    expect(oldTrash).not.toHaveBeenCalled();
    expect(currentTrash).not.toHaveBeenCalled();
  });
});

describe("NavigationSidebar virtual library root", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
    localStorage.removeItem(NAV_TREE_PREF_KEY);
  });

  it("renders one selectable root row with its direct-asset count", async () => {
    const onChooseFolder = vi.fn();
    const props = createNavigationProps({ onChooseFolder });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const rows = [...container.querySelectorAll<HTMLButtonElement>(".nav-row")];
    const rootRows = rows.filter((row) => (row.textContent ?? "").includes("Library root"));
    expect(rootRows).toHaveLength(1);
    expect(rootRows[0]?.classList.contains("is-active")).toBe(true);
    expect(rootRows[0]?.textContent).toContain("2");

    await act(async () => rootRows[0]?.click());
    expect(onChooseFolder).toHaveBeenCalledWith("root");
  });

  it("expands ancestors and focuses a folder revealed from a workspace tab", async () => {
    const parent = {
      folderId: "folder-parent",
      parentFolderId: null,
      name: "Parent",
      relativePath: "Parent",
      directAssetCount: 0,
      childFolderCount: 1,
    };
    const child = {
      folderId: "folder-child",
      parentFolderId: parent.folderId,
      name: "Child",
      relativePath: "Parent/Child",
      directAssetCount: 0,
      childFolderCount: 0,
    };
    localStorage.setItem(NAV_TREE_PREF_KEY, JSON.stringify({
      version: 1,
      collapsedFolderIds: [parent.folderId],
      collapsedCollectionIds: [],
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(createElement(
        LocaleProvider,
        null,
        createElement(NavigationSidebar, createNavigationProps({
          folders: [parent, child],
          revealTarget: { kind: "folder", id: child.folderId, requestId: 1 },
        })),
      ));
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
    });

    const childRow = container.querySelector<HTMLButtonElement>(
      `[data-nav-folder-id="${child.folderId}"]`,
    );
    expect(childRow).not.toBeNull();
    expect(document.activeElement).toBe(childRow);

    const parentRow = container.querySelector<HTMLButtonElement>(
      `[data-nav-folder-id="${parent.folderId}"]`,
    );
    const collapseParent =
      parentRow?.parentElement?.querySelector<HTMLButtonElement>(".nav-disclosure");
    await act(async () => {
      collapseParent?.click();
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
    });
    expect(container.querySelector(
      `[data-nav-folder-id="${child.folderId}"]`,
    )).toBeNull();
  });

  it("keeps nested folder and collection rows aligned with long labels and counts", async () => {
    const onChooseFolder = vi.fn();
    const onChooseCollection = vi.fn();
    const parentFolderName = "A very long parent folder name that must stay on one row";
    const childFolderName = "A deeply nested child folder with a long display name";
    const parentCollectionName = "A long parent collection name with many characters";
    const childCollectionName = "A long nested collection name with many characters";
    const parentFolderId = "folder-parent";
    const childFolderId = "folder-child";
    const parentCollectionId = "collection-parent";
    const childCollectionId = "collection-child";
    const parentCollection = {
      collectionId: parentCollectionId,
      parentId: null,
      name: parentCollectionName,
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 4,
      childCollectionCount: 1,
    };
    const childCollection = {
      collectionId: childCollectionId,
      parentId: parentCollectionId,
      name: childCollectionName,
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 2,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      activeCollectionId: childCollectionId,
      folders: [
        {
          folderId: parentFolderId,
          parentFolderId: null,
          name: parentFolderName,
          relativePath: "parent",
          directAssetCount: 3,
          childFolderCount: 1,
        },
        {
          folderId: childFolderId,
          parentFolderId: parentFolderId,
          name: childFolderName,
          relativePath: "parent/child",
          directAssetCount: 5,
          childFolderCount: 0,
        },
      ],
      collections: [parentCollection, childCollection],
      collectionTree: new Map([
        [null, [parentCollection]],
        [parentCollectionId, [childCollection]],
      ]),
      onChooseFolder,
      onChooseCollection,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const folderRows = [
      ...container.querySelectorAll<HTMLButtonElement>(
        'button[data-nav-folder-kind="managed"]',
      ),
    ];
    expect(folderRows).toHaveLength(2);
    const parentFolderRow = folderRows.find(
      (row) => row.dataset.navFolderId === parentFolderId,
    );
    const childFolderRow = folderRows.find(
      (row) => row.dataset.navFolderId === childFolderId,
    );
    expect(parentFolderRow?.querySelector(".nav-row-label")?.textContent).toBe(
      parentFolderName,
    );
    expect(childFolderRow?.querySelector(".nav-row-label")?.textContent).toBe(
      childFolderName,
    );
    expect(parentFolderRow?.getAttribute("data-hover-tip")).toBe(parentFolderName);
    expect(childFolderRow?.getAttribute("data-hover-tip")).toBe(childFolderName);
    expect(parentFolderRow?.style.paddingLeft).toBe("7px");
    expect(childFolderRow?.style.paddingLeft).toBe("7px");
    // Depth is relative to the shared section indent.
    expect(parentFolderRow?.closest<HTMLElement>(".nav-tree-row")?.style.getPropertyValue("--nav-depth-indent")).toBe(
      "0px",
    );
    expect(childFolderRow?.closest<HTMLElement>(".nav-tree-row")?.style.getPropertyValue("--nav-depth-indent")).toBe(
      "14px",
    );
    expect(
      parentFolderRow?.closest(".nav-tree-row")?.querySelector(".nav-disclosure"),
    ).not.toBeNull();
    expect(
      childFolderRow?.closest(".nav-tree-row")?.querySelector(".nav-disclosure-spacer"),
    ).not.toBeNull();
    expect(parentFolderRow?.querySelector(".nav-count")?.textContent).toBe("3");
    expect(childFolderRow?.querySelector(".nav-count")?.textContent).toBe("5");

    const collectionRows = [
      ...container.querySelectorAll<HTMLButtonElement>(
        "button[data-nav-collection-id]",
      ),
    ];
    expect(collectionRows).toHaveLength(2);
    const parentCollectionRow = collectionRows.find(
      (row) => row.dataset.navCollectionId === parentCollectionId,
    );
    const childCollectionRow = collectionRows.find(
      (row) => row.dataset.navCollectionId === childCollectionId,
    );
    expect(parentCollectionRow?.getAttribute("data-hover-tip")).toBe(parentCollectionName);
    expect(childCollectionRow?.getAttribute("data-hover-tip")).toBe(childCollectionName);
    expect(parentCollectionRow?.style.paddingLeft).toBe("7px");
    expect(childCollectionRow?.style.paddingLeft).toBe("7px");
    expect(
      parentCollectionRow?.closest<HTMLElement>(".nav-tree-row")?.style.getPropertyValue("--nav-depth-indent"),
    ).toBe("0px");
    expect(
      childCollectionRow?.closest<HTMLElement>(".nav-tree-row")?.style.getPropertyValue("--nav-depth-indent"),
    ).toBe("14px");
    expect(parentCollectionRow?.classList.contains("is-active")).toBe(false);
    expect(childCollectionRow?.classList.contains("is-active")).toBe(true);
    expect(parentCollectionRow?.querySelectorAll(".nav-count")).toHaveLength(1);
    expect(parentCollectionRow?.textContent).toContain("4");
    expect(parentCollectionRow?.textContent).not.toContain("1");
    expect(childCollectionRow?.querySelector(".nav-count")?.textContent).toBe("2");

    await act(async () => childCollectionRow?.click());
    await act(async () => childFolderRow?.click());
    expect(onChooseCollection).toHaveBeenCalledWith(childCollectionId);
    expect(onChooseFolder).toHaveBeenCalledWith(childFolderId);
  });

  it("reserves one trailing grid column for the asset count", () => {
    const styles = readFileSync(
      resolve(process.cwd(), "src/renderer/styles.css"),
      "utf8",
    );

    expect(styles).toMatch(
      /\.nav-row\s*\{[\s\S]*?grid-template-columns:\s*17px minmax\(0, 1fr\) auto;/,
    );
    expect(styles).not.toContain(".nav-child-count");
  });

  it("collapses and expands collection children via the disclosure button (Serpent-c42eb1)", async () => {
    const parentId = "collection-parent";
    const childId = "collection-child";
    const parentCollection = {
      collectionId: parentId,
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 4,
      childCollectionCount: 1,
    };
    const childCollection = {
      collectionId: childId,
      parentId,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 2,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [parentCollection, childCollection],
      collectionTree: new Map([
        [null, [parentCollection]],
        [parentId, [childCollection]],
      ]),
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const rows = () => [
      ...(container as HTMLDivElement).querySelectorAll<HTMLButtonElement>(
        "button[data-nav-collection-id]",
      ),
    ];
    // Both rows visible initially (expanded).
    expect(rows().map((row) => row.dataset.navCollectionId)).toEqual([
      parentId,
      childId,
    ]);

    // Parent row exposes a disclosure button with the chevron icon.
    const parentRow = rows().find(
      (row) => row.dataset.navCollectionId === parentId,
    );
    const disclosure = parentRow
      ? [...(container as HTMLDivElement).querySelectorAll<HTMLButtonElement>(".nav-disclosure")]
          .find((button) =>
            button.getAttribute("aria-label")?.includes("Parent"),
          )
      : undefined;
    expect(disclosure).toBeDefined();
    expect(disclosure?.getAttribute("aria-expanded")).toBe("true");

    // Collapse: child row disappears, disclosure flips to collapsed.
    await act(async () => disclosure?.click());
    expect(rows().map((row) => row.dataset.navCollectionId)).toEqual([
      parentId,
    ]);
    const collapsedDisclosure = [
      ...(container as HTMLDivElement).querySelectorAll<HTMLButtonElement>(".nav-disclosure"),
    ].find((button) => button.getAttribute("aria-label")?.includes("Parent"));
    expect(collapsedDisclosure?.getAttribute("aria-expanded")).toBe("false");

    // Expand: child row returns.
    await act(async () => collapsedDisclosure?.click());
    expect(rows().map((row) => row.dataset.navCollectionId)).toEqual([
      parentId,
      childId,
    ]);
  });

  it("highlights collection and trash rows for native File drags", async () => {
    const collection = {
      collectionId: "collection-1",
      parentId: null,
      name: "References",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 1,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [collection],
      collectionTree: new Map([[null, [collection]]]),
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const collectionRow = container.querySelector<HTMLButtonElement>(
      'button[data-nav-collection-id="collection-1"]',
    );
    const trashRow = [...container.querySelectorAll<HTMLButtonElement>(".nav-row")]
      .find((row) => /Trash|回收站/u.test(row.textContent ?? ""));
    expect(collectionRow).not.toBeNull();
    expect(trashRow).toBeDefined();

    const nativeFileTransfer = createDragTransfer(["Files"]);
    await act(async () => {
      dispatchDragEvent(collectionRow!, "dragover", nativeFileTransfer);
    });

    expect(collectionRow?.classList.contains("is-drop-target")).toBe(true);

    await act(async () => {
      dispatchDragEvent(trashRow!, "dragover", nativeFileTransfer);
    });

    expect(trashRow?.classList.contains("is-drop-target")).toBe(true);
    expect(collectionRow?.classList.contains("is-drop-target")).toBe(false);
  });

  it("routes only an active in-app native File drop to the trash", async () => {
    const files = [new File(["fixture"], "fixture.png", { type: "image/png" })];
    const onResolveManagedAssetDrop = vi.fn(async () => ["asset-1"]);
    const onAssetsDroppedOnTrash = vi.fn();
    const props = createNavigationProps({
      isInternalAssetDrag: () => true,
      onResolveManagedAssetDrop,
      onAssetsDroppedOnTrash,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const trashRow = [...container.querySelectorAll<HTMLButtonElement>(".nav-row")]
      .find((row) => /Trash|回收站/u.test(row.textContent ?? ""));
    expect(trashRow).toBeDefined();

    let dropEvent: Event | undefined;
    await act(async () => {
      dropEvent = dispatchDropEvent(trashRow!, createDragTransfer(["Files"], files));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(dropEvent?.defaultPrevented).toBe(true);
    expect(onResolveManagedAssetDrop).toHaveBeenCalledWith(files);
    expect(onAssetsDroppedOnTrash).toHaveBeenCalledWith(["asset-1"]);
  });

  it("accepts a native internal trash drop when the source allows copy but not move", async () => {
    const props = createNavigationProps({
      isInternalAssetDrag: () => true,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const trashRow = [...container.querySelectorAll<HTMLButtonElement>(".nav-row")]
      .find((row) => /Trash|回收站/u.test(row.textContent ?? ""));
    expect(trashRow).toBeDefined();
    const transfer = createDragTransfer(["Files"], [], "copyLink");

    let dragOver: Event | undefined;
    await act(async () => {
      dragOver = dispatchDragEvent(trashRow!, "dragover", transfer);
    });

    expect(dragOver?.defaultPrevented).toBe(true);
    expect(transfer.dropEffect).toBe("copy");
    expect(trashRow?.classList.contains("is-drop-target")).toBe(true);
  });

  it("does not accept a managed drag when the source allows no operation", async () => {
    const props = createNavigationProps({});
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const trashRow = [...container.querySelectorAll<HTMLButtonElement>(".nav-row")]
      .find((row) => /Trash|回收站/u.test(row.textContent ?? ""));
    expect(trashRow).toBeDefined();
    const transfer = createDragTransfer(
      ["application/x-serpent-managed-assets"],
      [],
      "none",
    );

    let dragOver: Event | undefined;
    await act(async () => {
      dragOver = dispatchDragEvent(trashRow!, "dragover", transfer);
    });

    expect(dragOver?.defaultPrevented).toBe(false);
    expect(trashRow?.classList.contains("is-drop-target")).toBe(false);
  });

  it("does not trash an external native File drop", async () => {
    const files = [new File(["fixture"], "fixture.png", { type: "image/png" })];
    const onResolveManagedAssetDrop = vi.fn(async () => ["asset-1"]);
    const onAssetsDroppedOnTrash = vi.fn();
    const props = createNavigationProps({
      isInternalAssetDrag: () => false,
      onResolveManagedAssetDrop,
      onAssetsDroppedOnTrash,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const trashRow = [...container.querySelectorAll<HTMLButtonElement>(".nav-row")]
      .find((row) => /Trash|回收站/u.test(row.textContent ?? ""));
    expect(trashRow).toBeDefined();

    await act(async () => {
      dispatchDropEvent(trashRow!, createDragTransfer(["Files"], files));
      await Promise.resolve();
    });

    expect(onResolveManagedAssetDrop).not.toHaveBeenCalled();
    expect(onAssetsDroppedOnTrash).not.toHaveBeenCalled();
  });

  it("keeps the child collection highlighted when a drag enters its row", async () => {
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 1,
      childCollectionCount: 1,
    };
    const child = {
      collectionId: "collection-child",
      parentId: parent.collectionId,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const onAssetsDroppedOnCollection = vi.fn();
    const onResolveManagedAssetDrop = vi.fn(async () => ["asset-1"]);
    const onImportDroppedFiles = vi.fn();
    let internalAssetDrag = true;
    const props = createNavigationProps({
      collections: [parent, child],
      collectionTree: new Map([
        [null, [parent]],
        [parent.collectionId, [child]],
      ]),
      onExternalDragOver: (event) => event.preventDefault(),
      onAssetsDroppedOnCollection,
      onResolveManagedAssetDrop,
      onImportDroppedFiles,
      isInternalAssetDrag: () => internalAssetDrag,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const parentRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${parent.collectionId}"]`,
    );
    const childRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${child.collectionId}"]`,
    );
    expect(parentRow).not.toBeNull();
    expect(childRow).not.toBeNull();

    for (const types of [["Files"], ["application/x-serpent-managed-assets"]]) {
      await act(async () => {
        const dragOver = dispatchDragEvent(
          childRow!,
          "dragover",
          createDragTransfer(types),
        );
        if (types[0] === "Files") {
          expect(dragOver.defaultPrevented).toBe(true);
        }
      });

      expect(childRow?.classList.contains("is-drop-target")).toBe(true);
      expect(parentRow?.classList.contains("is-drop-target")).toBe(false);
    }

    const nativeFileTransfer = {
      ...createDragTransfer(["Files"]),
      files: [new File(["asset"], "asset.png")],
    } as unknown as DataTransfer;
    let dropEvent: Event | undefined;
    await act(async () => {
      dropEvent = dispatchDropEvent(childRow!, nativeFileTransfer);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dropEvent?.defaultPrevented).toBe(true);
    expect(onResolveManagedAssetDrop).toHaveBeenCalledWith(
      nativeFileTransfer.files,
    );
    expect(onAssetsDroppedOnCollection).toHaveBeenCalledWith(
      child.collectionId,
      ["asset-1"],
      "move",
    );

    internalAssetDrag = false;
    await act(async () => {
      dropEvent = dispatchDropEvent(childRow!, nativeFileTransfer);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onResolveManagedAssetDrop).toHaveBeenCalledTimes(1);
    expect(onAssetsDroppedOnCollection).toHaveBeenCalledTimes(1);
    expect(onImportDroppedFiles).toHaveBeenCalledWith(
      nativeFileTransfer.files,
      undefined,
      child.collectionId,
      { files: nativeFileTransfer.files, html: "", uriList: "" },
    );
  });

  it("creates collections at the library root from the section plus button", async () => {
    const onAddCollection = vi.fn();
    const nested = {
      collectionId: "collection-nested",
      parentId: "collection-parent",
      name: "Nested",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 1,
    };
    const props = createNavigationProps({
      activeCollectionId: nested.collectionId,
      collections: [parent, nested],
      collectionTree: new Map([
        [null, [parent]],
        [parent.collectionId, [nested]],
      ]),
      onAddCollection,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const collectionSection = [
      ...container.querySelectorAll<HTMLElement>(".nav-section"),
    ].find((section) =>
      section.querySelector(".nav-section-heading")?.textContent?.match(/Collections|合集/u),
    );
    const addButton = [...(collectionSection?.querySelectorAll("button") ?? [])]
      .find((button) => button.getAttribute("aria-label")?.match(/Add|新建|添加/u));
    expect(addButton).toBeDefined();

    await act(async () => addButton?.click());

    expect(onAddCollection).toHaveBeenCalledWith(null);
  });

  it("moves a nested collection to the root from the collection list blank area", async () => {
    const onMoveCollectionToRoot = vi.fn();
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 1,
    };
    const child = {
      collectionId: "collection-child",
      parentId: parent.collectionId,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [parent, child],
      collectionTree: new Map([
        [null, [parent]],
        [parent.collectionId, [child]],
      ]),
      draggedCollectionId: child.collectionId,
      onMoveCollectionToRoot,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const childRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${child.collectionId}"]`,
    );
    const list = container.querySelector<HTMLElement>(".nav-collection-list");
    expect(childRow).not.toBeNull();
    expect(list).not.toBeNull();
    const transfer = createDragTransfer([]);

    await act(async () => {
      dispatchDragEvent(list!, "dragenter", transfer);
      dispatchDragEvent(list!, "dragover", transfer);
    });
    expect(list?.classList.contains("is-root-drop-target")).toBe(true);

    await act(async () => {
      const drop = dispatchDropEvent(list!, transfer);
      expect(drop.defaultPrevented).toBe(true);
    });
    expect(onMoveCollectionToRoot).toHaveBeenCalledWith(child.collectionId);
  });

  it("moves a nested collection to the root from a row gutter drop", async () => {
    const onMoveCollectionToRoot = vi.fn();
    const onNestCollection = vi.fn();
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 1,
    };
    const child = {
      collectionId: "collection-child",
      parentId: parent.collectionId,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [parent, child],
      collectionTree: new Map([
        [null, [parent]],
        [parent.collectionId, [child]],
      ]),
      draggedCollectionId: child.collectionId,
      onMoveCollectionToRoot,
      onNestCollection,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const childRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${child.collectionId}"]`,
    );
    const list = container.querySelector<HTMLElement>(".nav-collection-list");
    const gutter = childRow
      ?.closest(".nav-tree-row")
      ?.querySelector(".nav-disclosure-spacer");
    expect(childRow).not.toBeNull();
    expect(list).not.toBeNull();
    expect(gutter).not.toBeNull();
    const transfer = createDragTransfer([]);

    await act(async () => {
      dispatchDragEvent(gutter!, "dragenter", transfer);
      dispatchDragEvent(gutter!, "dragover", transfer);
    });
    expect(list?.classList.contains("is-root-drop-target")).toBe(true);

    await act(async () => {
      const drop = dispatchDropEvent(gutter!, transfer);
      expect(drop.defaultPrevented).toBe(true);
    });
    expect(onMoveCollectionToRoot).toHaveBeenCalledWith(child.collectionId);
    expect(onNestCollection).not.toHaveBeenCalled();
  });

  it("nests a collection when dropping onto another collection row", async () => {
    const onMoveCollectionToRoot = vi.fn();
    const onNestCollection = vi.fn();
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const child = {
      collectionId: "collection-child",
      parentId: null,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 1,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [parent, child],
      collectionTree: new Map([[null, [parent, child]]]),
      draggedCollectionId: child.collectionId,
      onMoveCollectionToRoot,
      onNestCollection,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const parentRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${parent.collectionId}"]`,
    );
    expect(parentRow).not.toBeNull();
    const transfer = createDragTransfer([]);

    await act(async () => {
      dispatchDropEvent(parentRow!, transfer);
    });
    expect(onNestCollection).toHaveBeenCalledWith(
      child.collectionId,
      parent.collectionId,
    );
    expect(onMoveCollectionToRoot).not.toHaveBeenCalled();
  });

  it("highlights a collection nest target the same way as a folder row", async () => {
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const child = {
      collectionId: "collection-child",
      parentId: null,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 1,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [parent, child],
      collectionTree: new Map([[null, [parent, child]]]),
      draggedCollectionId: child.collectionId,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const parentRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${parent.collectionId}"]`,
    );
    const list = container.querySelector<HTMLElement>(".nav-collection-list");
    expect(parentRow).not.toBeNull();
    expect(list).not.toBeNull();
    const transfer = createDragTransfer([]);

    await act(async () => {
      dispatchDragEvent(parentRow!, "dragenter", transfer);
      dispatchDragEvent(parentRow!, "dragover", transfer);
    });
    expect(parentRow?.classList.contains("is-drop-target")).toBe(true);
    expect(list?.classList.contains("is-root-drop-target")).toBe(false);
  });

  it("does not nest a collection onto its current parent", async () => {
    const onMoveCollectionToRoot = vi.fn();
    const onNestCollection = vi.fn();
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 1,
    };
    const child = {
      collectionId: "collection-child",
      parentId: parent.collectionId,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [parent, child],
      collectionTree: new Map([
        [null, [parent]],
        [parent.collectionId, [child]],
      ]),
      draggedCollectionId: child.collectionId,
      onMoveCollectionToRoot,
      onNestCollection,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const parentRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${parent.collectionId}"]`,
    );
    expect(parentRow).not.toBeNull();
    const transfer = createDragTransfer([]);

    await act(async () => {
      dispatchDropEvent(parentRow!, transfer);
    });
    expect(onNestCollection).not.toHaveBeenCalled();
    expect(onMoveCollectionToRoot).not.toHaveBeenCalled();
  });

  it("does not highlight a collection nest that would change nothing", async () => {
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 1,
    };
    const child = {
      collectionId: "collection-child",
      parentId: parent.collectionId,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [parent, child],
      collectionTree: new Map([
        [null, [parent]],
        [parent.collectionId, [child]],
      ]),
      draggedCollectionId: child.collectionId,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const parentRow = container.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${parent.collectionId}"]`,
    );
    expect(parentRow).not.toBeNull();
    const transfer = createDragTransfer([]);

    await act(async () => {
      dispatchDragEvent(parentRow!, "dragenter", transfer);
      dispatchDragEvent(parentRow!, "dragover", transfer);
    });
    expect(parentRow?.classList.contains("is-drop-target")).toBe(false);
  });

  it("does not highlight the collection blank area for a root collection", async () => {
    const onMoveCollectionToRoot = vi.fn();
    const rootCollection = {
      collectionId: "collection-root",
      parentId: null,
      name: "Root",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const props = createNavigationProps({
      collections: [rootCollection],
      collectionTree: new Map([[null, [rootCollection]]]),
      draggedCollectionId: rootCollection.collectionId,
      onMoveCollectionToRoot,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(NavigationSidebar, props),
        ),
      );
    });

    const list = container.querySelector<HTMLElement>(".nav-collection-list");
    expect(list).not.toBeNull();
    const transfer = createDragTransfer([]);

    await act(async () => {
      dispatchDragEvent(list!, "dragenter", transfer);
      dispatchDragEvent(list!, "dragover", transfer);
      dispatchDropEvent(list!, transfer);
    });

    expect(list?.classList.contains("is-root-drop-target")).toBe(false);
    expect(onMoveCollectionToRoot).not.toHaveBeenCalled();
  });
});

describe("NavigationSidebar folder-section blank area", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  const parentFolder = {
    folderId: "folder-parent",
    parentFolderId: null,
    name: "Parent",
    relativePath: "parent",
    directAssetCount: 3,
    childFolderCount: 1,
  };
  const childFolder = {
    folderId: "folder-child",
    parentFolderId: "folder-parent",
    name: "Child",
    relativePath: "parent/child",
    directAssetCount: 5,
    childFolderCount: 0,
  };
  /** Another root-level folder: a drop here really does change the parent. */
  const siblingFolder = {
    folderId: "folder-sibling",
    parentFolderId: null,
    name: "Sibling",
    relativePath: "sibling",
    directAssetCount: 1,
    childFolderCount: 0,
  };

  async function renderSidebar(
    overrides: Partial<NavigationSidebarProps> = {},
  ): Promise<HTMLElement> {
    const props = createNavigationProps({
      folders: [parentFolder, childFolder, siblingFolder],
      ...overrides,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          // Explicit preference keeps the renderer independent of
          // globalThis.localStorage (see the sibling suite).
          { children: null, initialPreference: "zh-CN" },
          createElement(NavigationSidebar, props),
        ),
      );
    });
    const nav = container.querySelector<HTMLElement>(".navigation-scroll");
    expect(nav).not.toBeNull();
    return nav!;
  }

  it("selects visible folder ranges in both directions without moving the anchor", async () => {
    const onChooseFolder = vi.fn();
    const onSelectFolderRange = vi.fn();
    const nav = await renderSidebar({ onChooseFolder, onSelectFolderRange });
    const rows = [...nav.querySelectorAll<HTMLButtonElement>("button[data-nav-folder-id]")];
    const ids = rows.map(row => row.dataset.navFolderId);
    expect(ids).toHaveLength(3);
    await act(() => rows[2]!.click());
    await act(() => { rows[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
    expect(onSelectFolderRange).toHaveBeenLastCalledWith(ids);
    await act(() => { rows[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
    expect(onSelectFolderRange).toHaveBeenLastCalledWith(ids.slice(1));
    expect(onChooseFolder).toHaveBeenCalledTimes(1);
  });

  it("starts a Shift range at the active collection after restoring navigation", async () => {
    const collections = ["Alpha", "Beta", "Gamma"].map((name, position) => ({
      collectionId: name, name, parentId: null, description: null, coverAssetId: null,
      assetCount: 0, position, childCollectionCount: 0,
    }));
    const nav = await renderSidebar({ collections, collectionTree: new Map([[null, collections]]), activeCollectionId: "Alpha" });
    await act(() => {
      nav.querySelector('button[data-nav-collection-id="Gamma"]')!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, shiftKey: true }));
    });
    expect(nav.querySelectorAll("[data-nav-collection-id].is-multi-selected")).toHaveLength(3);
  });

  it("excludes collapsed descendants from the sidebar tag range", async () => {
    const key = "serpent.sidebar-sections.v1";
    const previous = localStorage.getItem(key);
    try {
      localStorage.removeItem(key);
      const onBrowseTag = vi.fn();
      const tags = ["A", "B/hidden", "C"].map(name => ({ name, tagId: name, assetCount: 1 }));
      const nav = await renderSidebar({ tags, onBrowseTag });
      expect(nav.textContent).not.toMatch(/智能合集|Smart collections/i);
      const branch = nav.querySelector<HTMLButtonElement>('.nav-disclosure[aria-label="B"]')!;
      const section = branch.closest(".nav-section")!;
      await act(() => branch.click());
      const rows = section.querySelectorAll<HTMLButtonElement>(".nav-row");
      expect(rows).toHaveLength(3);
      await act(() => rows[0]!.click());
      await act(() => { rows[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
      expect(section.querySelectorAll(".is-multi-selected")).toHaveLength(3);
      expect(onBrowseTag).toHaveBeenCalledTimes(1);
      await act(() => rows[1]!.click());
      expect(section.querySelectorAll(".is-multi-selected")).toHaveLength(0);
    } finally {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });

  it("uses a replacement linked summary for row labels, availability, and actions", async () => {
    const onChooseFolder = vi.fn();
    const onRelinkFolder = vi.fn();
    const onConvertLinkedDialog = vi.fn();
    const onOpenContextMenu = vi.fn();
    const linkedRoot = {
      folderId: "linked-root-test",
      displayName: "Linked Old",
      status: "available" as const,
      assetCount: 4,
      absoluteRootPath: "source-root-old",
      linkedFolderId: "linked-root-test",
      relativePath: "",
      parentFolderId: null,
    };
    await renderSidebar({
      linkedFolders: [linkedRoot],
      onChooseFolder,
      onRelinkFolder,
      onConvertLinkedDialog,
      onOpenContextMenu,
    });
    const firstRow = folderRow(
      container!.querySelector<HTMLElement>(".navigation-scroll")!,
      linkedRoot.folderId,
    );

    expect(firstRow.querySelector(".nav-row-label")?.textContent).toBe("Linked Old");
    expect(firstRow.dataset.hoverTip).toContain("source-root-old");
    await act(async () => {
      firstRow.click();
      firstRow.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      }));
    });
    expect(onChooseFolder).toHaveBeenCalledWith(linkedRoot.folderId);
    expect(onOpenContextMenu).toHaveBeenCalledTimes(1);

    const replacement = {
      ...linkedRoot,
      displayName: "Linked New",
      status: "offline" as const,
      absoluteRootPath: "source-root-new",
    };
    await act(async () => {
      root?.render(createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(NavigationSidebar, createNavigationProps({
          folders: [parentFolder, childFolder, siblingFolder],
          linkedFolders: [replacement],
          onChooseFolder,
          onRelinkFolder,
          onConvertLinkedDialog,
          onOpenContextMenu,
        })),
      ));
    });
    const updatedRow = folderRow(
      container!.querySelector<HTMLElement>(".navigation-scroll")!,
      linkedRoot.folderId,
    );
    expect(updatedRow.querySelector(".nav-row-label")?.textContent).toBe("Linked New");
    expect(updatedRow.dataset.hoverTip).toContain("source-root-new");
    expect(updatedRow.dataset.hoverTip).not.toContain("source-root-old");

    await act(async () => {
      updatedRow.click();
      updatedRow.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      }));
    });
    // Module F Item 2: clicking an offline linked folder enters read-only view
    // (showing the 3-branch recovery bar) instead of dead-ending in relink.
    expect(onChooseFolder).toHaveBeenCalledTimes(2);
    expect(onChooseFolder).toHaveBeenLastCalledWith(linkedRoot.folderId);
    expect(onRelinkFolder).not.toHaveBeenCalled();
    expect(onOpenContextMenu).toHaveBeenCalledTimes(2);
  });

  it("keeps linked summary folderId reads linear as the linked tree grows", async () => {
    let folderIdReads = 0;
    const linkedCount = 48;
    const linkedFolders = Array.from({ length: linkedCount }, (_, index) => {
      const folderId = "linked-folder-" + index;
      return {
        get folderId() {
          folderIdReads += 1;
          return folderId;
        },
        displayName: "Linked " + index,
        status: "available" as const,
        assetCount: index,
        absoluteRootPath: "source-root-" + index,
        linkedFolderId: "linked-root-" + index,
        relativePath: "child-" + index,
        parentFolderId: null,
      } satisfies NavigationSidebarProps["linkedFolders"][number];
    });

    const nav = await renderSidebar({ linkedFolders });

    expect(
      nav.querySelectorAll('[data-nav-folder-kind="linked"]'),
    ).toHaveLength(linkedCount);
    expect(folderIdReads).toBeLessThanOrEqual(linkedCount * 3 + 8);
  });

  function folderRow(nav: HTMLElement, folderId: string): HTMLButtonElement {
    const row = nav.querySelector<HTMLButtonElement>(
      `button[data-nav-folder-id="${folderId}"]`,
    );
    expect(row).not.toBeNull();
    return row!;
  }

  /** The folder list container: its own box is the blank area's outer edge. */
  function folderList(nav: HTMLElement): HTMLElement {
    const list = nav.querySelector<HTMLElement>(".nav-folder-list");
    expect(list).not.toBeNull();
    return list!;
  }

  /** The indentation column left of a row: blank, but visually part of it. */
  function rowGutter(nav: HTMLElement, folderId: string): HTMLElement {
    const gutter = folderRow(nav, folderId).closest<HTMLElement>(".nav-tree-row");
    expect(gutter).not.toBeNull();
    return gutter!;
  }

  // Serpent-6e3b10
  it("returns to the library root when the folder list itself is clicked", async () => {
    const onChooseFolder = vi.fn();
    const nav = await renderSidebar({
      assetScope: "folder-child",
      onChooseFolder,
    });

    await act(async () => folderList(nav).click());

    expect(onChooseFolder).toHaveBeenCalledWith("root");
  });

  // Serpent-6e3b10 — the folder section's own empty state is inside the blank
  // area; the collections / smart-collections sections are not.
  it("returns to the library root when the folder section's empty state is clicked", async () => {
    const onChooseFolder = vi.fn();
    const nav = await renderSidebar({
      assetScope: "folder-child",
      folders: [],
      onChooseFolder,
    });
    const emptyState = nav.querySelector<HTMLElement>(
      ".nav-folder-list p.nav-empty",
    );
    expect(emptyState).not.toBeNull();

    await act(async () => emptyState!.click());

    expect(onChooseFolder).toHaveBeenCalledWith("root");
  });

  // Serpent-6e3b10
  it("returns to the library root when the indentation gutter is clicked", async () => {
    const onChooseFolder = vi.fn();
    const nav = await renderSidebar({
      assetScope: "folder-child",
      onChooseFolder,
    });

    await act(async () => rowGutter(nav, childFolder.folderId).click());

    expect(onChooseFolder).toHaveBeenCalledWith("root");
  });

  // Serpent-6e3b10 — everything outside the folder section stays inert.
  it("does not navigate from the rest of the pane", async () => {
    const onChooseFolder = vi.fn();
    const nav = await renderSidebar({
      assetScope: "folder-child",
      collections: [],
      smartCollections: [],
      onChooseFolder,
    });
    const collectionsEmptyState = [
      ...nav.querySelectorAll<HTMLElement>("p.nav-empty"),
    ].find((node) => !node.closest(".nav-folder-list"));
    const heading = nav.querySelector<HTMLElement>(".nav-section-heading > span");
    expect(collectionsEmptyState).toBeDefined();
    expect(heading).not.toBeNull();

    await act(async () => {
      collectionsEmptyState!.click();
      heading!.click();
      nav.click();
    });

    expect(onChooseFolder).not.toHaveBeenCalled();
  });

  // Serpent-316493 follow-up: right-clicking the blank area is a right-click on
  // the library root.
  it("opens the root context menu when the blank area is right-clicked", async () => {
    const onOpenRootFolderContextMenu = vi.fn();
    const nav = await renderSidebar({ onOpenRootFolderContextMenu });

    await act(async () => {
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 42,
        clientY: 24,
      });
      folderList(nav).dispatchEvent(event);
    });

    expect(onOpenRootFolderContextMenu).toHaveBeenCalledWith({ x: 42, y: 24 });
  });

  it("keeps a folder row right-click on that row's own menu", async () => {
    const onOpenRootFolderContextMenu = vi.fn();
    const nav = await renderSidebar({ onOpenRootFolderContextMenu });

    await act(async () => {
      folderRow(nav, childFolder.folderId).dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
    });

    expect(onOpenRootFolderContextMenu).not.toHaveBeenCalled();
  });

  // Serpent-a6c516: the 「资源库根目录」 row is the same subject as the blank area.
  it("opens the root context menu from the library root row", async () => {
    const onOpenRootFolderContextMenu = vi.fn();
    const nav = await renderSidebar({ onOpenRootFolderContextMenu });
    const rootRow = [
      ...nav.querySelectorAll<HTMLButtonElement>(".nav-row"),
    ].find((row) => row.textContent?.includes("资源库根目录"));
    expect(rootRow).toBeDefined();

    await act(async () => {
      rootRow!.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 7,
          clientY: 9,
        }),
      );
    });

    expect(onOpenRootFolderContextMenu).toHaveBeenCalledWith({ x: 7, y: 9 });
  });

  // Serpent-6e3b10
  it("keeps a folder row click on that folder and never falls back to the root", async () => {
    const onChooseFolder = vi.fn();
    const nav = await renderSidebar({ onChooseFolder });

    await act(async () => folderRow(nav, childFolder.folderId).click());

    expect(onChooseFolder).toHaveBeenCalledWith(childFolder.folderId);
    expect(onChooseFolder).not.toHaveBeenCalledWith("root");
  });

  // Serpent-6e3b10
  it("ignores blank-area clicks while an inline editor owns the click", async () => {
    const onChooseFolder = vi.fn();
    const nav = await renderSidebar({
      inlineFolderEdit: {
        kind: "create",
        parentFolderId: null,
        value: "New",
        error: null,
        submitting: false,
      },
      onChooseFolder,
    });

    await act(async () => {
      folderList(nav).click();
      rowGutter(nav, childFolder.folderId).click();
    });

    expect(onChooseFolder).not.toHaveBeenCalled();
  });

  // Serpent-b29bc4
  it("moves dragged folders to the library root when dropped on the blank area", async () => {
    const onFoldersDroppedOnFolder = vi.fn();
    const nav = await renderSidebar({ onFoldersDroppedOnFolder });
    const list = folderList(nav);
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    await act(async () => {
      dispatchDragEvent(list, "dragenter", transfer);
      dispatchDragEvent(list, "dragover", transfer);
    });
    expect(
      nav
        .querySelector(".nav-folder-list")!
        .classList.contains("is-root-drop-target"),
    ).toBe(true);

    let dropEvent: Event | undefined;
    await act(async () => {
      dropEvent = dispatchDropEvent(list, transfer);
    });

    expect(dropEvent?.defaultPrevented).toBe(true);
    expect(onFoldersDroppedOnFolder).toHaveBeenCalledWith(null, [
      childFolder.folderId,
    ]);
    expect(
      nav
        .querySelector(".nav-folder-list")!
        .classList.contains("is-root-drop-target"),
    ).toBe(false);
  });

  // Serpent-b29bc4
  it("moves dragged folders to the root when dropped on the gutter", async () => {
    const onFoldersDroppedOnFolder = vi.fn();
    const nav = await renderSidebar({ onFoldersDroppedOnFolder });
    const gutter = rowGutter(nav, childFolder.folderId);
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    await act(async () => {
      dispatchDragEvent(gutter, "dragenter", transfer);
      dispatchDragEvent(gutter, "dragover", transfer);
      dispatchDropEvent(gutter, transfer);
    });

    expect(onFoldersDroppedOnFolder).toHaveBeenCalledWith(null, [
      childFolder.folderId,
    ]);
  });

  // Serpent-b29bc4
  it("keeps a folder row drop on that row instead of the blank area", async () => {
    const onFoldersDroppedOnFolder = vi.fn();
    const nav = await renderSidebar({ onFoldersDroppedOnFolder });
    const row = folderRow(nav, parentFolder.folderId);
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    await act(async () => {
      // Real HTML5 drags fire dragenter before dragover; the row highlight is
      // set on dragenter, the drop decision on dragover.
      dispatchDragEvent(row, "dragenter", transfer);
      dispatchDragEvent(row, "dragover", transfer);
    });
    expect(row.classList.contains("is-drop-target")).toBe(true);
    expect(
      nav
        .querySelector(".nav-folder-list")!
        .classList.contains("is-root-drop-target"),
    ).toBe(false);

    await act(async () => {
      dispatchDropEvent(row, transfer);
    });

    expect(onFoldersDroppedOnFolder).toHaveBeenCalledWith(
      parentFolder.folderId,
      [childFolder.folderId],
    );
  });

  it("offers a managed folder drop on a linked row for confirmed cross-boundary move", async () => {
    const onManagedFolderDroppedOnLinked = vi.fn();
    const nav = await renderSidebar({
      linkedFolders: [{
        folderId: "linked-root-a",
        linkedFolderId: "linked-root-a",
        parentFolderId: null,
        relativePath: "",
        displayName: "Reference",
        absoluteRootPath: "/external/reference",
        status: "available",
        assetCount: 3,
      }],
      onManagedFolderDroppedOnLinked,
    });
    const sourceRow = folderRow(nav, childFolder.folderId);
    const linkedRow = folderRow(nav, "linked-root-a");
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    await act(async () => {
      dispatchDragEvent(sourceRow, "dragstart", transfer);
      dispatchDragEvent(linkedRow, "dragenter", transfer);
      dispatchDragEvent(linkedRow, "dragover", transfer);
    });

    expect(linkedRow.classList.contains("is-drop-target")).toBe(true);
    let dropEvent: Event | undefined;
    await act(async () => {
      dropEvent = dispatchDropEvent(linkedRow, transfer);
    });

    expect(dropEvent?.defaultPrevented).toBe(true);
    expect(onManagedFolderDroppedOnLinked).toHaveBeenCalledWith({
      folderId: childFolder.folderId,
      linkedFolderId: "linked-root-a",
      relativePath: "",
      targetName: "Reference",
    });
  });

  it("indexes multi-selection once instead of scanning selected ids for each row", async () => {
    const selectedFolderIds = [...Array.from({ length: 9713 }, (_, i) => String(i)), childFolder.folderId];
    const scan = vi.spyOn(selectedFolderIds, "includes");
    const nav = await renderSidebar({ selectedFolderIds });
    expect(folderRow(nav, childFolder.folderId).classList.contains("is-multi-selected")).toBe(true);
    expect(folderRow(nav, siblingFolder.folderId).classList.contains("is-multi-selected")).toBe(false);
    expect(scan).not.toHaveBeenCalled();
  });

  it("does not accept a multi-folder drop on a linked row", async () => {
    const onManagedFolderDroppedOnLinked = vi.fn();
    const nav = await renderSidebar({
      linkedFolders: [{
        folderId: "linked-root-a",
        linkedFolderId: "linked-root-a",
        parentFolderId: null,
        relativePath: "",
        displayName: "Reference",
        absoluteRootPath: "/external/reference",
        status: "available",
        assetCount: 3,
      }],
      selectedFolderIds: [childFolder.folderId, siblingFolder.folderId],
      onManagedFolderDroppedOnLinked,
    });
    const sourceRow = folderRow(nav, childFolder.folderId);
    const linkedRow = folderRow(nav, "linked-root-a");
    const transfer = createFolderDragTransfer([
      childFolder.folderId,
      siblingFolder.folderId,
    ]);

    await act(async () => {
      dispatchDragEvent(sourceRow, "dragstart", transfer);
      dispatchDragEvent(linkedRow, "dragenter", transfer);
      dispatchDragEvent(linkedRow, "dragover", transfer);
    });

    expect(linkedRow.classList.contains("is-drop-target")).toBe(false);
    let dropEvent: Event | undefined;
    await act(async () => {
      dropEvent = dispatchDropEvent(linkedRow, transfer);
    });
    expect(dropEvent?.defaultPrevented).toBe(false);
    expect(onManagedFolderDroppedOnLinked).not.toHaveBeenCalled();
  });

  // Serpent-b29bc4 — dragging off the blank area onto a row must hand the
  // highlight over instead of leaving both lit.
  it("clears the blank-area highlight once the drag hovers a folder row", async () => {
    const onFoldersDroppedOnFolder = vi.fn();
    const nav = await renderSidebar({ onFoldersDroppedOnFolder });
    const list = nav.querySelector<HTMLElement>(".nav-folder-list")!;
    const row = folderRow(nav, parentFolder.folderId);
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    await act(async () => {
      dispatchDragEvent(list, "dragenter", transfer);
      dispatchDragEvent(list, "dragover", transfer);
    });
    expect(list.classList.contains("is-root-drop-target")).toBe(true);

    await act(async () => {
      dispatchDragEvent(row, "dragenter", transfer);
      dispatchDragEvent(row, "dragover", transfer);
    });

    expect(list.classList.contains("is-root-drop-target")).toBe(false);
    expect(row.classList.contains("is-drop-target")).toBe(true);
  });

  // Serpent-374266: a target that would change nothing is not a target — it must
  // not highlight (and therefore never shows the "cannot move" notice).
  it("does not highlight folder targets that would change nothing", async () => {
    const nav = await renderSidebar();
    const childRow = folderRow(nav, childFolder.folderId);
    const parentRow = folderRow(nav, parentFolder.folderId);
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    // The drag payload is unreadable during dragover (protected mode), so the
    // sidebar records the ids at dragstart; replay that here.
    await act(async () => {
      dispatchDragEvent(childRow, "dragstart", transfer);
    });

    await act(async () => {
      // Its current parent, and its own row.
      dispatchDragEvent(parentRow, "dragenter", transfer);
      dispatchDragEvent(parentRow, "dragover", transfer);
      dispatchDragEvent(childRow, "dragenter", transfer);
      dispatchDragEvent(childRow, "dragover", transfer);
    });

    expect(parentRow.classList.contains("is-drop-target")).toBe(false);
    expect(childRow.classList.contains("is-drop-target")).toBe(false);
  });

  // Serpent-374266 — the counterpart: a real reparent still highlights.
  it("still highlights a folder target that would change the parent", async () => {
    const nav = await renderSidebar();
    const childRow = folderRow(nav, childFolder.folderId);
    const siblingRow = folderRow(nav, siblingFolder.folderId);
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    await act(async () => {
      dispatchDragEvent(childRow, "dragstart", transfer);
      dispatchDragEvent(siblingRow, "dragenter", transfer);
      dispatchDragEvent(siblingRow, "dragover", transfer);
    });

    expect(siblingRow.classList.contains("is-drop-target")).toBe(true);
  });

  // Serpent-374266 — folders that already live at the root have nowhere to go.
  it("does not highlight the blank area for folders already at the root", async () => {
    const nav = await renderSidebar();
    const parentRow = folderRow(nav, parentFolder.folderId);
    const list = folderList(nav);
    const transfer = createFolderDragTransfer([parentFolder.folderId]);

    await act(async () => {
      dispatchDragEvent(parentRow, "dragstart", transfer);
      dispatchDragEvent(list, "dragenter", transfer);
      dispatchDragEvent(list, "dragover", transfer);
    });

    expect(list.classList.contains("is-root-drop-target")).toBe(false);
  });

  // Serpent-b29bc4 — one more time: no folder drag, no root move.
  it("moves nothing when a folder is dropped outside the folder section", async () => {    const onFoldersDroppedOnFolder = vi.fn();
    const nav = await renderSidebar({ onFoldersDroppedOnFolder });
    const collectionsHeading = [
      ...nav.querySelectorAll<HTMLElement>(".nav-section-heading > span"),
    ].find((node) => node.textContent?.trim() === "合集");
    expect(collectionsHeading).toBeDefined();
    const transfer = createFolderDragTransfer([childFolder.folderId]);

    await act(async () => {
      dispatchDragEvent(collectionsHeading!, "dragenter", transfer);
      dispatchDragEvent(collectionsHeading!, "dragover", transfer);
      dispatchDropEvent(collectionsHeading!, transfer);
    });

    expect(onFoldersDroppedOnFolder).not.toHaveBeenCalled();
  });

  // Serpent-b29bc4 — blank space must not become a new asset/file target.
  it("leaves asset and native-file drags over the blank area untouched", async () => {
    const onFoldersDroppedOnFolder = vi.fn();
    const onExternalDrop = vi.fn();
    const nav = await renderSidebar({
      onFoldersDroppedOnFolder,
      onExternalDrop,
    });
    const list = folderList(nav);
    const assetTransfer = {
      ...createDragTransfer(["application/x-serpent-managed-assets"]),
      getData: () => JSON.stringify(["asset-1"]),
    } as unknown as DataTransfer;
    const fileTransfer = {
      ...createDragTransfer(["Files"]),
      files: [new File(["asset"], "asset.png")],
    } as unknown as DataTransfer;

    let assetDragOver: Event | undefined;
    let fileDrop: Event | undefined;
    await act(async () => {
      assetDragOver = dispatchDragEvent(list, "dragover", assetTransfer);
      fileDrop = dispatchDropEvent(list, fileTransfer);
    });

    expect(assetDragOver?.defaultPrevented).toBe(false);
    expect(fileDrop?.defaultPrevented).toBe(false);
    expect(
      nav
        .querySelector(".nav-folder-list")!
        .classList.contains("is-root-drop-target"),
    ).toBe(false);
    expect(onFoldersDroppedOnFolder).not.toHaveBeenCalled();
    expect(onExternalDrop).not.toHaveBeenCalled();
  });

  it("filters the folder tree from the heading search and keeps ancestors", async () => {
    const nav = await renderSidebar();
    const openSearch = [...nav.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "搜索文件夹",
    );
    expect(openSearch).toBeDefined();
    await act(async () => {
      openSearch!.click();
    });
    const input = nav.querySelector<HTMLInputElement>("input.nav-section-search");
    const slot = input?.closest(".nav-section-search-slot");
    expect(input).not.toBeNull();
    expect(slot?.classList.contains("is-open")).toBe(true);
    expect(slot?.previousElementSibling?.classList.contains("nav-section-heading")).toBe(true);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "Child");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(nav.querySelector("[data-nav-folder-id='folder-child']")).not.toBeNull();
    expect(nav.querySelector("[data-nav-folder-id='folder-parent']")).not.toBeNull();
    expect(nav.querySelector("[data-nav-folder-id='folder-sibling']")).toBeNull();
  });
  it("inserts a folder beside a row in another parent (custom order)", async () => {
    const onFoldersDroppedOnFolder = vi.fn();
    const nav = await renderSidebar({ onFoldersDroppedOnFolder });
    const draggedRow = folderRow(nav, childFolder.folderId);
    const targetRow = folderRow(nav, siblingFolder.folderId);
    const transfer = createFolderDragTransfer([childFolder.folderId]);
    setRowRect(targetRow);

    await act(async () => {
      dispatchDragEvent(draggedRow, "dragstart", transfer);
      dispatchDragEvent(targetRow, "dragenter", transfer, 101);
      dispatchDragEvent(targetRow, "dragover", transfer, 101);
    });

    expect(
      targetRow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
    ).toBe("before");

    await act(async () => {
      dispatchDropEvent(targetRow, transfer);
    });

    expect(onFoldersDroppedOnFolder).toHaveBeenCalledWith(
      null,
      [childFolder.folderId],
      { blockingUi: false },
    );
  });

  it("aligns top-level rows while keeping the root gutter in the sidebar inset", () => {
    const css = readFileSync("src/renderer/styles.css", "utf8");
    expect(css).toContain("--nav-row-indent: var(--nav-depth-indent, 0px)");
    expect(css).toMatch(/\.nav-folder-list,\s*\.nav-collection-list\s*\{[^}]*margin-left: calc\(-1 \* var\(--ui-space-3\)\);\s*padding-left: var\(--ui-space-3\)/);
  });

  it("aligns the insertion line with a nested folder row", async () => {
    const nav = await renderSidebar();
    const draggedRow = folderRow(nav, siblingFolder.folderId);
    const targetRow = folderRow(nav, childFolder.folderId);
    const transfer = createFolderDragTransfer([siblingFolder.folderId]);
    transfer.setDragImage = vi.fn();
    setRowRect(targetRow);

    await act(async () => {
      dispatchDragEvent(draggedRow, "dragstart", transfer);
      dispatchDragEvent(targetRow, "dragover", transfer, 101);
    });

    expect(transfer.setDragImage).toHaveBeenCalledWith(
      draggedRow.querySelector(".nav-entity-glyph"), -12, -18,
    );
    const line = targetRow
      .closest(".nav-tree-row")
      ?.querySelector<HTMLElement>(".nav-folder-insert-line");
    expect(line).not.toBeNull();
    expect(line?.parentElement?.style.getPropertyValue("--nav-depth-indent")).toBe("14px");
    const css = readFileSync("src/renderer/styles.css", "utf8");
    expect(css).toMatch(/\.nav-tree-row\s*\{[^}]*padding-left: var\(--nav-row-indent\)/);
    expect(css).toMatch(/\.nav-folder-insert-line\s*\{[^}]*left: calc\(var\(--nav-row-indent\) \+ 18px\)/);
  });

  it("offsets the source glyph when dragging a Quick Access pin", async () => {
    try {
      changePins("library-1", [{ kind: "folder", id: siblingFolder.folderId }]);
      const nav = await renderSidebar();
      const row = nav.querySelector<HTMLButtonElement>(".quick-access button.nav-row")!;
      const transfer = createDragTransfer([]);
      transfer.setDragImage = vi.fn();
      await act(async () => {
        dispatchDragEvent(row, "dragstart", transfer);
      });
      expect(transfer.setDragImage).toHaveBeenCalledWith(row.querySelector(".nav-entity-glyph"), -12, -18);
    } finally {
      localStorage.removeItem("serpent.quick-access.v1:library-1");
    }
  });

  it("reorders collections with the custom insertion line", async () => {
    localStorage.removeItem(collectionCustomOrderKey("library-1"));
    const onNestCollection = vi.fn();
    const onMoveCollectionToRoot = vi.fn();
    const first = {
      collectionId: "collection-first",
      parentId: null,
      name: "First",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const second = {
      collectionId: "collection-second",
      parentId: null,
      name: "Second",
      description: null,
      coverAssetId: null,
      position: 1,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const nav = await renderSidebar({
      collections: [first, second],
      collectionTree: new Map([[null, [first, second]]]),
      draggedCollectionId: second.collectionId,
      onNestCollection,
      onMoveCollectionToRoot,
    });
    const targetRow = nav.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${first.collectionId}"]`,
    )!;
    const source = nav.querySelector<HTMLElement>(
      `.collection-drop-target[data-nav-collection-id="${second.collectionId}"]`,
    )!;
    const transfer = createDragTransfer([]);
    transfer.setDragImage = vi.fn();
    setRowRect(targetRow);

    await act(async () => {
      dispatchDragEvent(source, "dragstart", transfer);
      dispatchDragEvent(targetRow, "dragover", transfer, 101);
    });
    expect(transfer.setDragImage).toHaveBeenCalledWith(source.querySelector(".nav-entity-glyph"), -12, -18);
    expect(
      targetRow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
    ).toBe("before");

    await act(async () => {
      dispatchDropEvent(targetRow, transfer);
    });

    expect(onNestCollection).not.toHaveBeenCalled();
    expect(onMoveCollectionToRoot).not.toHaveBeenCalled();
    const stored = JSON.parse(
      localStorage.getItem(collectionCustomOrderKey("library-1")) ?? "{}",
    ) as Record<string, number>;
    const secondPosition = stored[customOrderKey(null, second.collectionId)];
    const firstPosition = stored[customOrderKey(null, first.collectionId)];
    expect(typeof secondPosition).toBe("number");
    expect(typeof firstPosition).toBe("number");
    expect(secondPosition as number).toBeLessThan(firstPosition as number);
  });

  it("nests a collection when inserted beside a child at another level", async () => {
    localStorage.removeItem(collectionCustomOrderKey("library-1"));
    const onNestCollection = vi.fn();
    const parent = {
      collectionId: "collection-parent",
      parentId: null,
      name: "Parent",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 1,
    };
    const child = {
      collectionId: "collection-child",
      parentId: parent.collectionId,
      name: "Child",
      description: null,
      coverAssetId: null,
      position: 0,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const dragged = {
      collectionId: "collection-dragged",
      parentId: null,
      name: "Dragged",
      description: null,
      coverAssetId: null,
      position: 1,
      assetCount: 0,
      childCollectionCount: 0,
    };
    const nav = await renderSidebar({
      collections: [parent, child, dragged],
      collectionTree: new Map([
        [null, [parent, dragged]],
        [parent.collectionId, [child]],
      ]),
      draggedCollectionId: dragged.collectionId,
      onNestCollection,
    });
    const targetRow = nav.querySelector<HTMLButtonElement>(
      `button[data-nav-collection-id="${child.collectionId}"]`,
    )!;
    const transfer = createDragTransfer([]);
    setRowRect(targetRow);

    await act(async () => {
      dispatchDragEvent(targetRow, "dragover", transfer, 120);
    });
    expect(
      targetRow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
    ).toBe("after");

    await act(async () => {
      dispatchDropEvent(targetRow, transfer);
    });

    expect(onNestCollection).toHaveBeenCalledWith(
      dragged.collectionId,
      parent.collectionId,
      { blockingUi: false },
    );
  });

  it("drags and persists custom order for linked roots and virtual linked subdirectories", async () => {
    localStorage.removeItem(folderCustomOrderKey("library-1"));
    localStorage.removeItem(FOLDER_SORT_PREF_KEY);
    const onFoldersDroppedOnFolder = vi.fn();
    const onFoldersDroppedOnTrash = vi.fn();
    const linkedFolders = [
      {
        folderId: "linked-root-a",
        linkedFolderId: "linked-root-a",
        parentFolderId: null,
        relativePath: "",
        displayName: "LinkedAlpha",
        absoluteRootPath: "/external/alpha",
        status: "available" as const,
        assetCount: 2,
      },
      {
        folderId: "lfv:linked-root-a/sub-a",
        linkedFolderId: "linked-root-a",
        parentFolderId: "linked-root-a",
        relativePath: "sub-a",
        displayName: "SubA",
        absoluteRootPath: "/external/alpha",
        status: "available" as const,
        assetCount: 1,
      },
      {
        folderId: "lfv:linked-root-a/sub-b",
        linkedFolderId: "linked-root-a",
        parentFolderId: "linked-root-a",
        relativePath: "sub-b",
        displayName: "SubB",
        absoluteRootPath: "/external/alpha",
        status: "available" as const,
        assetCount: 1,
      },
      {
        folderId: "linked-root-b",
        linkedFolderId: "linked-root-b",
        parentFolderId: null,
        relativePath: "",
        displayName: "LinkedBeta",
        absoluteRootPath: "/external/beta",
        status: "available" as const,
        assetCount: 3,
      },
    ];
    try {
      const nav = await renderSidebar({
        linkedFolders,
        onFoldersDroppedOnFolder,
        onFoldersDroppedOnTrash,
      });

      const rootARow = folderRow(nav, "linked-root-a");
      const rootBRow = folderRow(nav, "linked-root-b");
      const subARow = folderRow(nav, "lfv:linked-root-a/sub-a");
      const subBRow = folderRow(nav, "lfv:linked-root-a/sub-b");
      const managedSiblingRow = folderRow(nav, siblingFolder.folderId);
      expect(rootARow.getAttribute("draggable")).toBe("true");
      expect(subARow.getAttribute("draggable")).toBe("true");

      // Reorder LinkedBeta after Managed Sibling at the library root.
      const rootTransfer = createLinkedReorderTransfer(["linked-root-b"]);
      setRowRect(managedSiblingRow);
      await act(async () => {
        dispatchDragEvent(rootBRow, "dragstart", rootTransfer);
        dispatchDragEvent(managedSiblingRow, "dragenter", rootTransfer, 120);
        dispatchDragEvent(managedSiblingRow, "dragover", rootTransfer, 120);
      });
      expect(
        managedSiblingRow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
      ).toBe("after");
      await act(async () => {
        dispatchDropEvent(managedSiblingRow, rootTransfer);
      });

      // Reorder virtual subdirectory SubB before SubA inside LinkedAlpha.
      const subTransfer = createLinkedReorderTransfer(["lfv:linked-root-a/sub-b"]);
      setRowRect(subARow);
      await act(async () => {
        dispatchDragEvent(subBRow, "dragstart", subTransfer);
        dispatchDragEvent(subARow, "dragenter", subTransfer, 101);
        dispatchDragEvent(subARow, "dragover", subTransfer, 101);
      });
      expect(
        subARow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
      ).toBe("before");
      await act(async () => {
        dispatchDropEvent(subARow, subTransfer);
      });

      // Linked reorder never calls managed folder move or trash.
      expect(onFoldersDroppedOnFolder).not.toHaveBeenCalled();
      expect(onFoldersDroppedOnTrash).not.toHaveBeenCalled();

      const folderIdsInDom = [...nav.querySelectorAll<HTMLElement>("[data-nav-folder-id]")].map(
        (node) => node.getAttribute("data-nav-folder-id"),
      );
      expect(folderIdsInDom.indexOf("linked-root-b")).toBeGreaterThan(
        folderIdsInDom.indexOf(siblingFolder.folderId),
      );
      expect(folderIdsInDom.indexOf("lfv:linked-root-a/sub-b")).toBeLessThan(
        folderIdsInDom.indexOf("lfv:linked-root-a/sub-a"),
      );

      // Persisted order survives re-mount (restart/reload simulation).
      const stored = JSON.parse(
        localStorage.getItem(folderCustomOrderKey("library-1")) ?? "{}",
      ) as Record<string, number>;
      expect(stored[customOrderKey(null, "linked-root-b")]).toBeGreaterThan(
        stored[customOrderKey(null, siblingFolder.folderId)]!,
      );
      expect(stored[customOrderKey("linked-root-a", "lfv:linked-root-a/sub-b")]).toBeLessThan(
        stored[customOrderKey("linked-root-a", "lfv:linked-root-a/sub-a")]!,
      );

      // Cross-parent linked reorder (dragging SubB beside LinkedBeta) is rejected.
      const crossTransfer = createLinkedReorderTransfer(["lfv:linked-root-a/sub-b"]);
      setRowRect(rootBRow);
      await act(async () => {
        dispatchDragEvent(subBRow, "dragstart", crossTransfer);
        dispatchDragEvent(rootBRow, "dragover", crossTransfer, 101);
      });
      expect(
        rootBRow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
      ).toBeNull();

      // Managed folder cannot insert beside a virtual linked subdirectory,
      // but CAN insert beside a root-level linked folder.
      const managedTransfer = createFolderDragTransfer([siblingFolder.folderId]);
      const currentSubARow = folderRow(nav, "lfv:linked-root-a/sub-a");
      const currentRootARow = folderRow(nav, "linked-root-a");
      const currentManagedSiblingRow = folderRow(nav, siblingFolder.folderId);
      setRowRect(currentSubARow);
      setRowRect(currentRootARow);
      await act(async () => {
        dispatchDragEvent(currentManagedSiblingRow, "dragstart", managedTransfer);
        dispatchDragEvent(currentSubARow, "dragover", managedTransfer, 101);
      });
      expect(
        currentSubARow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
      ).toBeNull();
      await act(async () => {
        dispatchDragEvent(currentRootARow, "dragover", managedTransfer, 101);
      });
      expect(
        currentRootARow.closest(".nav-tree-row")?.getAttribute("data-insert-edge"),
      ).toBe("before");
    } finally {
      localStorage.removeItem(folderCustomOrderKey("library-1"));
    }
  });

  it("allows linked folder dragging only for Quick Access outside custom sort mode", async () => {
    localStorage.setItem(
      FOLDER_SORT_PREF_KEY,
      JSON.stringify({ version: 1, mode: "name", order: "asc" }),
    );
    try {
      const nav = await renderSidebar({
        linkedFolders: [
          {
            folderId: "linked-root-a",
            linkedFolderId: "linked-root-a",
            parentFolderId: null,
            relativePath: "",
            displayName: "LinkedAlpha",
            absoluteRootPath: "/external/alpha",
            status: "available",
            assetCount: 1,
          },
        ],
      });
      const row = folderRow(nav, "linked-root-a");
      expect(row.getAttribute("draggable")).toBe("true");
      const transfer = createDragTransfer([]);
      transfer.setData = vi.fn();
      transfer.setDragImage = vi.fn();
      await act(async () => {
        dispatchDragEvent(row, "dragstart", transfer);
      });
      expect(transfer.setDragImage).toHaveBeenCalledWith(row.querySelector(".nav-entity-glyph"), -12, -18);
      expect(transfer.setData).toHaveBeenCalledTimes(1);
      expect(transfer.setData).toHaveBeenCalledWith(quickDragType, expect.stringContaining("linked-root-a"));
      await act(async () => toggleQuickOption("enabled"));
      expect(folderRow(nav, "linked-root-a").getAttribute("draggable")).toBe("false");
    } finally {
      localStorage.removeItem("serpent.quick-access.v1");
      localStorage.removeItem(FOLDER_SORT_PREF_KEY);
    }
  });

});
