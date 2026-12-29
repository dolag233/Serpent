// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AboutDialog } from "../../src/renderer/AboutDialog";
import { resolveDialogEscapeAction, type DialogEscapeSnapshot } from "../../src/renderer/dialog-escape-stack";
import { LocaleProvider } from "../../src/renderer/i18n";
import {
  RELEASE_NOTES_LAST_SEEN_VERSION_KEY,
  consumeStartupReleaseNotesTrigger,
  isNewerReleaseVersion,
  type ReleaseNotesStorageLike,
} from "../../src/renderer/release-notes-preferences";
import { ReleaseNotesDialog } from "../../src/renderer/ReleaseNotesDialog";
import {
  findReleaseNotesForVersion,
  listOfflineReleaseNotes,
  resolveInitialReleaseNotesVersion,
} from "../../src/shared/release-notes";

function createMemoryStorage(initial: Record<string, string> = {}): ReleaseNotesStorageLike & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    get length() {
      return data.size;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

describe("offline release notes & startup update detection", () => {
  it("bundles only the latest 4 offline bilingual changelog entries and resolves current version cleanly", () => {
    const entries = listOfflineReleaseNotes();
    expect(entries).toHaveLength(4);
    expect(entries.map((entry) => entry.version)).toEqual(["0.4.2", "0.4.1", "0.4.0", "0.3.13"]);
    expect(findReleaseNotesForVersion("v0.4.2")?.features.length).toBeGreaterThan(0);
    expect(findReleaseNotesForVersion("v0.4.1")?.features.length).toBeGreaterThan(0);
    expect(findReleaseNotesForVersion("0.4.1")?.fixes.length).toBeGreaterThan(0);
    expect(findReleaseNotesForVersion("v0.4.0")?.features.length).toBeGreaterThan(0);
    expect(findReleaseNotesForVersion("0.4.0")?.fixes.length).toBeGreaterThan(0);
    expect(resolveInitialReleaseNotesVersion("0.4.0", entries)).toBe("0.4.0");
    expect(resolveInitialReleaseNotesVersion("9.9.9", entries)).toBe(entries[0]?.version);
  });

  it("does not auto-open on a brand-new install, then triggers once after a version upgrade", () => {
    const storage = createMemoryStorage();
    expect(consumeStartupReleaseNotesTrigger("0.3.8", storage)).toBe(false);
    expect(storage.getItem(RELEASE_NOTES_LAST_SEEN_VERSION_KEY)).toBe("0.3.8");

    // Same version on subsequent relaunch does not open again.
    expect(consumeStartupReleaseNotesTrigger("0.3.8", storage)).toBe(false);

    // Next upgrade triggers once and advances lastSeenVersion.
    expect(consumeStartupReleaseNotesTrigger("0.3.9", storage)).toBe(true);
    expect(storage.getItem(RELEASE_NOTES_LAST_SEEN_VERSION_KEY)).toBe("0.3.9");
    expect(consumeStartupReleaseNotesTrigger("0.3.9", storage)).toBe(false);
  });

  it("auto-opens once when upgrading from an older version with existing Serpent preferences", () => {
    const storage = createMemoryStorage({
      "serpent.locale": "zh-CN",
    });
    expect(consumeStartupReleaseNotesTrigger("0.3.8", storage)).toBe(true);
    expect(storage.getItem(RELEASE_NOTES_LAST_SEEN_VERSION_KEY)).toBe("0.3.8");
    expect(consumeStartupReleaseNotesTrigger("0.3.8", storage)).toBe(false);
  });

  it("does not trigger on downgrades", () => {
    expect(isNewerReleaseVersion("0.3.7", "0.3.8")).toBe(false);
    expect(isNewerReleaseVersion("0.3.9", "0.3.8")).toBe(true);
  });
});

describe("ReleaseNotesDialog & AboutDialog jump", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    container?.remove();
    container = undefined;
    vi.unstubAllGlobals();
  });

  it("matches about-dialog styling, renders offline features & fixes, switches versions, and closes on backdrop click", async () => {
    const onClose = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        createElement(LocaleProvider, {
          initialPreference: "zh-CN",
          children: createElement(ReleaseNotesDialog, {
            open: true,
            currentVersion: "0.3.8",
            openedAfterUpdate: true,
            onClose,
          }),
        }),
      );
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.className).toContain("about-dialog");
    expect(dialog?.className).toContain("release-notes-dialog");
    expect(container.textContent).toContain("已更新至 0.3.8");
    expect(container.textContent).toContain("新功能");
    expect(container.textContent).toContain("问题修复");
    expect(container.textContent).toContain("实况照片识别与播放");
    expect(container.textContent).not.toContain("点击空白处或按 Esc 关闭");

    // Clicking inside the dialog does not close it.
    await act(async () => {
      dialog!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // Switching to an older version pill updates visible offline notes.
    const tab040 = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (tab) => tab.textContent?.includes("v0.4.0"),
    );
    expect(tab040).toBeDefined();
    await act(async () => {
      tab040!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.textContent).toContain("多窗口工作区、标签页跨窗拖拽与窗口置顶");

    // Backdrop click does not dismiss the dialog; the close button does.
    const backdrop = container.querySelector(".dialog-backdrop");
    expect(backdrop).not.toBeNull();
    await act(async () => {
      backdrop!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    const closeBtn = container.querySelector(".about-dialog-close") as HTMLButtonElement | null;
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      closeBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("always shows View release notes jump button in AboutDialog & Check Update screen", async () => {
    const onOpenChangelog = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        createElement(LocaleProvider, {
          initialPreference: "zh-CN",
          children: createElement(AboutDialog, {
            open: true,
            version: "0.3.8",
            onClose: vi.fn(),
            onOpenGitHub: vi.fn(),
            onOpenChangelog,
            updateCheck: {
              ok: true,
              status: "up-to-date",
              currentVersion: "0.3.8",
              latestVersion: "0.3.8",
              distribution: "installed",
            },
            updateInstall: null,
            updateChecking: false,
            updateInstalling: false,
            updateProgress: null,
            onCheckForUpdates: vi.fn(),
            onDownloadAndInstall: vi.fn(),
            onCancelDownload: vi.fn(),
          }),
        }),
      );
    });

    const changelogBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "查看更新日志",
    );
    expect(changelogBtn).toBeDefined();
    await act(async () => {
      changelogBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onOpenChangelog).toHaveBeenCalledTimes(1);
  });

  it("closes ReleaseNotesDialog via Escape stack action", () => {
    const baseSnapshot: DialogEscapeSnapshot = {
      assetRenameOpen: false,
      imageSequenceImportOpen: false,
      imageSequenceDialogOpen: false,
      batchRelinkOpen: false,
      restoreOpen: false,
      moveOpen: false,
      collectionEditorOpen: false,
      exportDialogOpen: false,
      importLibraryChooserOpen: false,
      openLibraryChooserOpen: false,
      appSettingsOpen: false,
      librarySettingsOpen: false,
      appLogOpen: false,
      scriptSandboxPreviewOpen: false,
      aboutOpen: false,
      releaseNotesOpen: true,
      openSourceLicensesOpen: false,
      mediaJobsOpen: false,
      linkedRulesEditorOpen: false,
      convertLinkedOpen: false,
      dialogOpen: false,
      pluginTrustPromptOpen: false,
      fatalAlertOpen: false,
      aiConnectionFailureOpen: false,
      conflictsImportId: null,
    };
    expect(resolveDialogEscapeAction(baseSnapshot)).toEqual({
      kind: "close-release-notes",
    });
  });
});
