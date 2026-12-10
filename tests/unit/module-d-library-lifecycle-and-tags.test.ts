// @vitest-environment happy-dom
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  annotateRecentLibraryAvailability,
  isSerpentLibraryAvailableOnDisk,
  readRecentLibraryEntries,
  relinkRecentLibrary,
  rememberRecentLibrary,
} from "../../src/main/recent-libraries";
import { tryHandleLibraryOwnedRequest } from "../../src/main/library-request/library";
import { tryHandleRelinkOwnedRequest } from "../../src/main/library-request/relink";
import { executeAssetIngestionMainCommand } from "../../src/main/commands/asset-ingestion";
import {
  computeBatchRemapCandidates,
  extractOfflineLinkedRoots,
  findCommonRootPrefix,
  isPathStrictlyInsideBase,
} from "../../src/shared/linked-folder-batch-relink";
import { BatchLinkedFolderRelinkDialog } from "../../src/renderer/BatchLinkedFolderRelinkDialog";
import {
  ImportLibraryChooserDialog,
  OpenLibraryChooserDialog,
} from "../../src/renderer/LibraryChooserDialog";
import { LibrarySettingsDialog } from "../../src/renderer/LibrarySettingsDialog";
import { RecentLibraryList } from "../../src/renderer/RecentLibraryList";
import { TagManagementWorkspace } from "../../src/renderer/TagManagementWorkspace";
import { LocaleProvider } from "../../src/renderer/i18n";
import { createWorkspaceNavHistory } from "../../src/renderer/workspace-nav-history";
import type { LinkedFolderSummary, TagSummary } from "../../src/shared/asset-types";

describe("Module D: Library Lifecycle & Tag Management UX", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function createValidSerpentLibraryDir(parent: string, name: string): string {
    const libDir = path.join(parent, name);
    mkdirSync(path.join(libDir, ".serpent"), { recursive: true });
    writeFileSync(path.join(libDir, ".serpent", "library.db"), "sqlite-placeholder");
    return libDir;
  }

  function mount(node: React.ReactElement): HTMLDivElement {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root?.render(node);
    });
    return container;
  }

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    container?.remove();
    container = undefined;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- Item 1 ---
  it("Item 1: LibrarySettingsDialog Basic Info omits the dead description placeholder card", () => {
    const el = mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(LibrarySettingsDialog, {
          open: true,
          initialCategory: "general",
          library: {
            libraryId: "00000000-0000-4000-8000-000000000001",
            displayName: "Design Refs",
            displayPath: "/tmp/design-refs",
          },
          gitignoreContent: "",
          onClose: vi.fn(),
          onSaveName: vi.fn(async () => undefined),
          onSaveGitignore: vi.fn(async () => undefined),
          onPreviewGitignore: vi.fn(async () => ({
            rows: [],
            currentCount: 0,
            addedCount: 0,
            removedCount: 0,
            truncated: false,
          })),
          syncCallbacks: {
            syncListServers: vi.fn(async () => ({ ok: true as const, value: [] })),
            syncProbe: vi.fn(async () => ({ ok: false as const, message: "" })),
            syncPreview: vi.fn(async () => ({ ok: false as const, message: "" })),
            syncRun: vi.fn(async () => ({ ok: false as const, message: "" })),
            syncSaveBinding: vi.fn(async () => ({ ok: true as const })),
            syncGetBinding: vi.fn(async () => ({ ok: true as const, value: null })),
          },
          syncProgress: null,
          aiCallbacks: {} as never,
          onOpenGlobalAiSettings: vi.fn(),
          embeddingCallbacks: {} as never,
          embeddingIndex: null,
        }),
      ),
    );

    expect(el.textContent).toContain("资源库名称");
    expect(el.textContent).toContain("资源库位置");
    expect(el.textContent).not.toContain("资源库简介");
    expect(el.textContent).not.toContain("简介功能暂未支持");
  });

  // --- Item 2 ---
  it("Item 2: detects offline recent libraries on disk and relinks them cleanly", async () => {
    const tmp = makeTempDir("serpent-recent-");
    const storeFile = path.join(tmp, "recent-library.json");
    const onlineDir = createValidSerpentLibraryDir(tmp, "OnlineLib");
    const relocatedDir = createValidSerpentLibraryDir(tmp, "RelocatedLib");
    const missingDir = path.join(tmp, "MissingLib");
    const invalidDir = path.join(tmp, "NotALibrary");
    mkdirSync(invalidDir, { recursive: true });

    rememberRecentLibrary(storeFile, { path: missingDir, name: "MovedLib" });
    rememberRecentLibrary(storeFile, { path: onlineDir, name: "OnlineLib" });

    expect(isSerpentLibraryAvailableOnDisk(onlineDir)).toBe(true);
    expect(isSerpentLibraryAvailableOnDisk(missingDir)).toBe(false);
    expect(isSerpentLibraryAvailableOnDisk(invalidDir)).toBe(false);

    const annotated = annotateRecentLibraryAvailability(
      readRecentLibraryEntries(storeFile),
    );
    expect(annotated.find((e) => e.path === onlineDir)?.offline).toBe(false);
    expect(annotated.find((e) => e.path === missingDir)?.offline).toBe(true);

    // Main-owned IPC: reject invalid folder, then succeed on valid .serpent dir
    const refreshMenu = vi.fn();
    let nextPick: string | undefined = invalidDir;
    const runtime = {
      getActiveLibraryOpenCancellation: () => undefined,
      logInfo: vi.fn(),
      logError: vi.fn(),
      selectDirectory: vi.fn(async () => nextPick),
      recentLibraryPath: () => storeFile,
      readRecentLibraryEntries,
      removeRecentLibrary: vi.fn(),
      relinkRecentLibrary,
      refreshApplicationMenuRecentLibraries: refreshMenu,
      cleanupExternalSource: vi.fn(async () => undefined),
      getPendingEagleOpenSourcePath: () => undefined,
      setPendingEagleOpenSourcePath: vi.fn(),
      getPendingBillfishOpenSourcePath: () => undefined,
      setPendingBillfishOpenSourcePath: vi.fn(),
    };

    const rejected = await tryHandleLibraryOwnedRequest(
      { type: "library.relink-recent.request", libraryPath: missingDir },
      runtime,
    );
    expect(rejected).toMatchObject({ ok: false, error: { code: "LIBRARY_NOT_FOUND" } });

    nextPick = relocatedDir;
    const relinked = await tryHandleLibraryOwnedRequest(
      { type: "library.relink-recent.request", libraryPath: missingDir },
      runtime,
    );
    expect(relinked).toMatchObject({
      ok: true,
      type: "library.recent-relinked",
      cancelled: false,
      oldPath: missingDir,
      newPath: relocatedDir,
    });
    expect(refreshMenu).toHaveBeenCalledTimes(1);
    const updated = readRecentLibraryEntries(storeFile);
    expect(updated.some((e) => e.path === relocatedDir && e.name === "MovedLib")).toBe(true);
    expect(updated.some((e) => e.path === missingDir)).toBe(false);
  });

  it("Item 2: RecentLibraryList renders offline badge and inline relink button for missing libraries", () => {
    const onOpenRecent = vi.fn();
    const onRelinkRecent = vi.fn();
    const el = mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(RecentLibraryList, {
          recentLibraries: [
            { path: "/nas/online-lib", name: "Online", offline: false },
            { path: "/nas/offline-lib", name: "OfflineLib", offline: true },
          ],
          onOpenRecent,
          onRelinkRecent,
        }),
      ),
    );

    const badges = el.querySelectorAll('[data-testid="recent-library-offline-badge"]');
    expect(badges).toHaveLength(1);
    expect(badges[0]?.textContent).toBe("离线");

    const relinkButtons = el.querySelectorAll<HTMLElement>(
      '[data-testid="recent-library-relink-btn"]',
    );
    expect(relinkButtons).toHaveLength(1);
    expect(relinkButtons[0]?.textContent).toBe("重新指定路径");

    act(() => {
      relinkButtons[0]?.click();
    });
    expect(onRelinkRecent).toHaveBeenCalledWith("/nas/offline-lib");
    expect(onOpenRecent).not.toHaveBeenCalled();
  });

  // --- Items 3 & 4 ---
  it("Items 3 & 4: OpenLibraryChooser uses migration wording; ImportLibraryChooser uses import wording with default-checked subfolder option", () => {
    const elOpen = mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(OpenLibraryChooserDialog, {
          open: true,
          onOpenSerpent: vi.fn(),
          onOpenEagle: vi.fn(),
          onOpenBillfish: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    const openDisclosure = elOpen.querySelector<HTMLButtonElement>(
      "button.import-chooser-disclosure",
    );
    expect(openDisclosure?.textContent).toContain("迁移");
    act(() => {
      openDisclosure?.click();
    });
    expect(elOpen.textContent).toContain("从 Eagle 资源库迁移…");
    expect(elOpen.textContent).toContain("从 Billfish 资源库迁移…");

    act(() => {
      root?.unmount();
    });

    const onImportEagle = vi.fn();
    const onImportBillfish = vi.fn();
    const elImport = mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(ImportLibraryChooserDialog, {
          open: true,
          externalKind: "import",
          onImportFolder: vi.fn(),
          onImportZip: vi.fn(),
          onImportEagle,
          onImportBillfish,
          onCancel: vi.fn(),
        }),
      ),
    );

    const importDisclosure = elImport.querySelector<HTMLButtonElement>(
      "button.import-chooser-disclosure",
    );
    act(() => {
      importDisclosure?.click();
    });

    expect(elImport.textContent).toContain("从 Eagle 资源库导入…");
    expect(elImport.textContent).toContain("从 Billfish 资源库导入…");
    // No inline checkbox box inside the chooser list
    expect(elImport.querySelector("#import-external-source-subfolder")).toBeNull();

    const buttons = Array.from(elImport.querySelectorAll<HTMLButtonElement>("button"));
    const eagleBtn = buttons.find((b) => b.textContent?.includes("从 Eagle 资源库导入…"));
    expect(eagleBtn).toBeDefined();

    // Clicking opens the dedicated import settings popup dialog
    act(() => {
      eagleBtn?.click();
    });
    expect(elImport.textContent).toContain("放入独立的来源子文件夹");
    expect(elImport.textContent).toContain("普通文件夹");
    expect(elImport.textContent).not.toContain("托管文件夹");

    const toggleBtn = elImport.querySelector<HTMLButtonElement>(
      "#import-external-source-subfolder",
    );
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.getAttribute("aria-checked")).toBe("true");

    // Confirm with default checked -> placeInSourceSubfolder: true
    const confirmEagleBtn = Array.from(
      elImport.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent?.includes("选择并导入…"));
    expect(confirmEagleBtn).toBeDefined();
    act(() => {
      confirmEagleBtn?.click();
    });
    expect(onImportEagle).toHaveBeenCalledWith({ placeInSourceSubfolder: true });

    // Now open Billfish settings popup, toggle OFF -> placeInSourceSubfolder: false
    const billfishBtn = Array.from(
      elImport.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent?.includes("从 Billfish 资源库导入…"));
    expect(billfishBtn).toBeDefined();
    act(() => {
      billfishBtn?.click();
    });
    const toggleBtn2 = elImport.querySelector<HTMLButtonElement>(
      "#import-external-source-subfolder",
    );
    act(() => {
      toggleBtn2?.click();
    });
    expect(toggleBtn2?.getAttribute("aria-checked")).toBe("false");
    const confirmBillfishBtn = Array.from(
      elImport.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent?.includes("选择并导入…"));
    act(() => {
      confirmBillfishBtn?.click();
    });
    expect(onImportBillfish).toHaveBeenCalledWith({ placeInSourceSubfolder: false });
  });

  it("Item 4: main asset-ingestion command forwards placeInSourceSubfolder to worker commands", async () => {
    const tmp = makeTempDir("serpent-ext-");
    const eagleDir = path.join(tmp, "MyRefs.library");
    mkdirSync(eagleDir, { recursive: true });
    process.env.SERPENT_E2E_IMPORT_EAGLE_LIBRARY = eagleDir;
    process.env.SERPENT_E2E_IMPORT_BILLFISH_LIBRARY = eagleDir;
    try {
      const runtime = {
        createNativeDialogHost: () => ({ isE2e: () => true } as never),
        materializeSelectedExternalLibrary: vi.fn(async () => ({
          sourceRootPath: eagleDir,
          cleanup: vi.fn(async () => undefined),
        })),
        rememberExternalSource: vi.fn((m: { sourceRootPath: string }) => m.sourceRootPath),
        fallbackDirectoryForLibraryId: () => tmp,
        selectImportSources: vi.fn(async () => undefined),
        isUnpackagedE2e: () => true,
      };
      const eagleCmd = await executeAssetIngestionMainCommand(
        {
          type: "asset.import-eagle.request",
          libraryId: "lib-1",
          sourceKind: "library",
          placeInSourceSubfolder: true,
        },
        runtime,
      );
      expect(eagleCmd).toEqual({
        type: "asset.import-eagle",
        libraryId: "lib-1",
        sourceRootPath: eagleDir,
        placeInSourceSubfolder: true,
      });

      const billfishCmd = await executeAssetIngestionMainCommand(
        {
          type: "asset.import-billfish.request",
          libraryId: "lib-1",
          sourceKind: "library",
          placeInSourceSubfolder: false,
        },
        runtime,
      );
      expect(billfishCmd).toEqual({
        type: "asset.import-billfish",
        libraryId: "lib-1",
        sourceRootPath: eagleDir,
        placeInSourceSubfolder: false,
      });
    } finally {
      delete process.env.SERPENT_E2E_IMPORT_EAGLE_LIBRARY;
      delete process.env.SERPENT_E2E_IMPORT_BILLFISH_LIBRARY;
    }
  });

  // --- Item 5 ---
  it("Item 5: computes common missing root prefixes and batch-relink previews on disk", async () => {
    const folders: LinkedFolderSummary[] = [
      {
        folderId: "lf-1",
        displayName: "Textures",
        status: "offline",
        assetCount: 12,
        absoluteRootPath: "/Volumes/OldNAS/Art/Textures",
        relativePath: "",
      },
      {
        folderId: "lf-2",
        displayName: "Models",
        status: "offline",
        assetCount: 8,
        absoluteRootPath: "/Volumes/OldNAS/Art/3D/Models",
        relativePath: "",
      },
      {
        folderId: "lf-sub",
        displayName: "Subdir",
        status: "offline",
        assetCount: 2,
        absoluteRootPath: "/Volumes/OldNAS/Art/Textures",
        relativePath: "Subdir",
      },
      {
        folderId: "lf-online",
        displayName: "Local",
        status: "available",
        assetCount: 5,
        absoluteRootPath: "/Users/me/Local",
        relativePath: "",
      },
    ];

    const offlineRoots = extractOfflineLinkedRoots(folders);
    expect(offlineRoots.map((f) => f.folderId)).toEqual(["lf-1", "lf-2"]);

    const prefix = findCommonRootPrefix(offlineRoots.map((f) => f.absoluteRootPath));
    expect(prefix).toBe("/Volumes/OldNAS/Art");

    // Also verify Windows path prefix handling
    expect(
      findCommonRootPrefix(["Z:\\Studio\\Refs\\A", "Z:\\Studio\\Refs\\Sub\\B"]),
    ).toBe("Z:\\Studio\\Refs");

    const tmp = makeTempDir("serpent-batch-relink-");
    mkdirSync(path.join(tmp, "Textures"), { recursive: true });
    // Intentionally leave `3D/Models` absent to test partial match preview

    const candidates = computeBatchRemapCandidates(offlineRoots, prefix, tmp);
    expect(candidates[0]?.candidatePath).toBe(path.join(tmp, "Textures"));
    expect(candidates[1]?.candidatePath).toBe(path.join(tmp, "3D", "Models"));

    const previewRes = await tryHandleRelinkOwnedRequest(
      {
        type: "linked-folder.relink-batch.preview.request",
        libraryId: "lib-1",
        oldPrefix: prefix,
        folders: offlineRoots,
      },
      {
        cancelRelinkPreview: vi.fn(),
        selectRelinkBaseDirectory: async () => tmp,
      },
    );
    expect(previewRes).toMatchObject({
      ok: true,
      type: "linked-folder.relink-batch.preview",
      cancelled: false,
      newBaseDir: tmp,
      matchedCount: 1,
      unmatchedCount: 1,
    });
  });

  it("Item 5: BatchLinkedFolderRelinkDialog hides when 0 offline folders and renders preview/apply when 2+", () => {
    const elEmpty = mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(BatchLinkedFolderRelinkDialog, {
          open: true,
          offlineFolders: [],
          preview: null,
          onChooseBaseDir: vi.fn(),
          onApply: vi.fn(),
          onDismiss: vi.fn(),
        }),
      ),
    );
    expect(elEmpty.innerHTML).toBe("");

    act(() => {
      root?.unmount();
    });

    const onChooseBaseDir = vi.fn();
    const onApply = vi.fn();
    const elOpen = mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(BatchLinkedFolderRelinkDialog, {
          open: true,
          offlineFolders: [
            { folderId: "lf-1", displayName: "Textures", absoluteRootPath: "/mnt/old/Textures" },
            { folderId: "lf-2", displayName: "Audio", absoluteRootPath: "/mnt/old/Audio" },
          ],
          preview: {
            cancelled: false,
            newBaseDir: "/mnt/new",
            items: [
              {
                folderId: "lf-1",
                displayName: "Textures",
                oldPath: "/mnt/old/Textures",
                candidatePath: "/mnt/new/Textures",
                matched: true,
              },
              {
                folderId: "lf-2",
                displayName: "Audio",
                oldPath: "/mnt/old/Audio",
                candidatePath: "/mnt/new/Audio",
                matched: false,
              },
            ],
            matchedCount: 1,
            unmatchedCount: 1,
          },
          onChooseBaseDir,
          onApply,
          onDismiss: vi.fn(),
        }),
      ),
    );

    expect(elOpen.textContent).toContain("/mnt/old");
    expect(elOpen.textContent).toContain("预计可重新连接 1 / 2 个文件夹");
    const applyBtn = Array.from(
      elOpen.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent?.includes("应用修复（1 个）"));
    expect(applyBtn).toBeDefined();
    expect(applyBtn?.disabled).toBe(false);
    act(() => {
      applyBtn?.click();
    });
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  // --- Item 6 ---
  it("Item 6: preserves TagManagementWorkspace query, sort order, and scroll position across nav history back/forward", () => {
    const history = createWorkspaceNavHistory({ kind: "all" });
    history.push({ kind: "tag-management" });
    history.saveCurrentViewport({ scrollTop: 320, scrollProgress: 0.4, scrollExtent: 800 });
    history.saveCurrentTagManagementState({
      query: "anime",
      sortKey: "count",
      sortDirection: "desc",
    });

    // Navigate away to a tag's assets
    history.push({ kind: "tag", tagId: "tag-1" });
    expect(history.current).toEqual({ kind: "tag", tagId: "tag-1" });
    expect(history.currentTagManagementState).toBeNull();

    // Navigate Back -> restored state + scroll viewport
    const backLoc = history.back();
    expect(backLoc).toEqual({ kind: "tag-management" });
    expect(history.currentViewport.scrollTop).toBe(320);
    expect(history.currentTagManagementState).toEqual({
      query: "anime",
      sortKey: "count",
      sortDirection: "desc",
    });

    const tags: TagSummary[] = [
      { tagId: "t1", name: "anime-bg", assetCount: 10 },
      { tagId: "t2", name: "anime-char", assetCount: 25 },
      { tagId: "t3", name: "photo", assetCount: 40 },
    ];
    const onViewStateChange = vi.fn();

    const el = mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(TagManagementWorkspace, {
          tags,
          busy: false,
          initialViewState: history.currentTagManagementState,
          onViewStateChange,
          onCreate: vi.fn(async () => true),
          onRename: vi.fn(async () => true),
          onDeleteMany: vi.fn(async () => true),
          onMerge: vi.fn(async () => true),
          onOpenTag: vi.fn(),
          onSearchTags: vi.fn(),
        }),
      ),
    );

    const searchInput = el.querySelector<HTMLInputElement>("input.tag-management-search");
    expect(searchInput?.value).toBe("anime");

    const chips = Array.from(el.querySelectorAll(".tag-management-chip"));
    expect(chips).toHaveLength(2);
    // Sorted by count desc -> anime-char (25) before anime-bg (10)
    expect(chips[0]?.textContent).toContain("anime-char");
    expect(chips[1]?.textContent).toContain("anime-bg");
    expect(onViewStateChange).toHaveBeenCalledWith({
      query: "anime",
      sortKey: "count",
      sortDirection: "desc",
    });
  });

  it("Item 5 (security & keyboard): blocks path traversal in batch remap and dismisses dialog via Escape layer", async () => {
    expect(isPathStrictlyInsideBase("/Volumes/NewNAS", "/Volumes/NewNAS/Textures")).toBe(true);
    expect(isPathStrictlyInsideBase("/Volumes/NewNAS", "/Volumes/NewNAS")).toBe(false);
    expect(isPathStrictlyInsideBase("/Volumes/NewNAS", "/Volumes/NewNAS/../Other")).toBe(false);
    expect(isPathStrictlyInsideBase("D:\\Media", "D:\\Media\\Sub\\Leaf")).toBe(true);
    expect(isPathStrictlyInsideBase("D:\\Media", "C:\\Media\\Sub")).toBe(false);

    const previewRes = await tryHandleRelinkOwnedRequest(
      {
        type: "linked-folder.relink-batch.preview.request",
        libraryId: "lib-1",
        oldPrefix: "/Volumes/Old",
        folders: [
          {
            folderId: "f-evil",
            displayName: "../etc",
            absoluteRootPath: "/Volumes/Old/../../etc",
          },
          {
            folderId: "f-dotdot",
            displayName: "..",
            absoluteRootPath: "/Volumes/Old/..",
          },
        ],
      },
      {
        cancelRelinkPreview: () => {},
        selectRelinkBaseDirectory: async () => "/Volumes/NewBase",
        isDirectoryOnDisk: () => true,
      },
    );

    expect(previewRes?.ok).toBe(true);
    if (previewRes && previewRes.ok && previewRes.type === "linked-folder.relink-batch.preview") {
      for (const item of previewRes.items) {
        expect(item.candidatePath).not.toContain("..");
      }
      const dotdot = previewRes.items.find((i) => i.folderId === "f-dotdot");
      expect(dotdot?.matched).toBe(false);
    }

    const onDismiss = vi.fn();
    mount(
      createElement(
        LocaleProvider,
        { children: null, initialPreference: "zh-CN" },
        createElement(BatchLinkedFolderRelinkDialog, {
          open: true,
          offlineFolders: [
            { folderId: "f1", displayName: "Refs", absoluteRootPath: "/Old/Refs" },
            { folderId: "f2", displayName: "Tex", absoluteRootPath: "/Old/Tex" },
          ],
          preview: null,
          busy: false,
          onChooseBaseDir: vi.fn(),
          onApply: vi.fn(),
          onDismiss,
        }),
      ),
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
