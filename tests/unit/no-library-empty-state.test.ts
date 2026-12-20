import { describe, expect, it } from "vitest";

import { en } from "../../src/renderer/i18n/catalogs/en";
import { zhCN } from "../../src/renderer/i18n/catalogs/zh-CN";
import { buildRecentLibraryMenuEntries } from "../../src/renderer/LibrarySwitcher";

/**
 * Serpent-y0au / REQ-LIB-002: no-library start + create dialog must expose
 * open-existing copy and list all recents when nothing is open.
 */
describe("no-library open-existing affordances (Serpent-y0au / Serpent-kipk)", () => {
  it("ships zh/en copy for empty-state recents and create-dialog open existing", () => {
    expect(zhCN.empty.recentLibraries.length).toBeGreaterThan(0);
    expect(en.empty.recentLibraries.length).toBeGreaterThan(0);
    expect(zhCN.empty.noLibraryTitle).toBe("创建本地资源库");
    expect(en.empty.noLibraryTitle.toLowerCase()).toContain("library");
    expect(zhCN.dialog.createLibrary.openExisting).toContain("打开");
    expect(en.dialog.createLibrary.openExisting.toLowerCase()).toContain("open");
    expect(zhCN.dialog.createLibrary.existingSection.length).toBeGreaterThan(0);
    expect(en.dialog.createLibrary.existingSection.length).toBeGreaterThan(0);
    expect(zhCN.dialog.openEagleLibrary.title).toContain("Eagle");
    expect(en.dialog.openEagleLibrary.title.toLowerCase()).toContain("eagle");
    expect(zhCN.dialog.openEagleLibrary.submit).toContain("保存");
    expect(en.dialog.openEagleLibrary.submit.toLowerCase()).toContain("save");
    expect(zhCN.progress.openingLibrary).toContain("打开");
    expect(en.progress.openingLibrary.toLowerCase()).toContain("opening");
    expect(zhCN.progress.cancelOpen).toContain("取消打开");
    expect(en.progress.cancelOpen.toLowerCase()).toContain("cancel");
    expect(zhCN.dialog.importLibraryChooser.external).toContain("迁移创建资源库");
    expect(en.dialog.importLibraryChooser.external.toLowerCase()).toContain(
      "migrate from eagle / billfish",
    );
  });

  it("shows every recent entry on the no-library surface (no current path)", () => {
    const entries = [
      { path: "/libs/a", name: "甲" },
      { path: "/libs/b", name: "乙" },
    ];
    expect(buildRecentLibraryMenuEntries(entries, null)).toEqual(entries);
  });
});
