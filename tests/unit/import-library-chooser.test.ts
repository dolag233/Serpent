// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImportLibraryChooserDialog, OpenLibraryChooserDialog } from "../../src/renderer/ImportLibraryChooserDialog";
import { LocaleProvider } from "../../src/renderer/i18n";

describe("ImportLibraryChooserDialog external library open", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("keeps Eagle and Billfish collapsed until 迁移创建资源库 is expanded", async () => {
    const onOpenEagle = vi.fn();
    const onOpenBillfish = vi.fn();
    const onImportFolder = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "en" },
          createElement(ImportLibraryChooserDialog, {
            open: true,
            onImportFolder,
            onImportZip: vi.fn(),
            onOpenEagle,
            onOpenBillfish,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    expect(findButton(/从 Eagle 资源库迁移|Migrate from Eagle library/)).toBeUndefined();
    expect(
      findButton(/从 Billfish 资源库迁移|Migrate from Billfish library/),
    ).toBeUndefined();

    const disclosure = findButton(/迁移创建资源库|Migrate from Eagle \/ Billfish/);
    expect(disclosure).toBeDefined();
    expect(disclosure?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      disclosure?.click();
    });

    expect(disclosure?.getAttribute("aria-expanded")).toBe("true");
    const eagle = findButton(/从 Eagle 资源库迁移|Migrate from Eagle library/);
    const billfish = findButton(/从 Billfish 资源库迁移|Migrate from Billfish library/);
    expect(eagle).toBeDefined();
    expect(eagle?.disabled).toBe(false);
    expect(eagle?.className).toContain("secondary-button");
    expect(eagle?.parentElement?.className).toContain("dialog-actions");
    expect(billfish?.disabled).toBe(false);

    await act(async () => {
      eagle?.click();
    });
    expect(onOpenEagle).toHaveBeenCalledTimes(1);
    expect(onOpenBillfish).not.toHaveBeenCalled();
    expect(onImportFolder).not.toHaveBeenCalled();
  });

  it("uses import-external copy and the merge Eagle action when a library is open", async () => {
    const onImportEagle = vi.fn();
    const onImportBillfish = vi.fn();
    const onOpenEagle = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(ImportLibraryChooserDialog, {
            open: true,
            externalKind: "import",
            onImportFolder: vi.fn(),
            onImportZip: vi.fn(),
            onOpenEagle,
            onImportEagle,
            onImportBillfish,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    const disclosure = findButton(/导入到当前资源库/);
    expect(disclosure).toBeDefined();
    expect(findButton(/迁移创建资源库/)).toBeUndefined();

    await act(async () => {
      disclosure?.click();
    });

    const eagle = findButton(/从 Eagle 资源库导入/);
    expect(eagle).toBeDefined();
    expect(eagle?.className).toContain("secondary-button");
    expect(eagle?.parentElement?.className).toContain("dialog-actions");
    expect(findButton(/从 Billfish 资源库导入/)?.disabled).toBe(false);

    await act(async () => {
      eagle?.click();
    });
    expect(onImportEagle).not.toHaveBeenCalled();
    await act(async () => { findButton(/选择并导入/)?.click(); });
    expect(onImportEagle).toHaveBeenCalledTimes(1);
    expect(onImportEagle).toHaveBeenCalledWith({ placeInSourceSubfolder: true });
    expect(onOpenEagle).not.toHaveBeenCalled();
  });

  it("exposes distinct pack vs library buttons when pack handlers are provided", async () => {
    const onImportEaglePack = vi.fn();
    const onImportBillfishPack = vi.fn();
    const onImportEagle = vi.fn();
    const onImportBillfish = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(ImportLibraryChooserDialog, {
            open: true,
            externalKind: "import",
            onImportFolder: vi.fn(),
            onImportZip: vi.fn(),
            onImportEagle,
            onImportEaglePack,
            onImportBillfish,
            onImportBillfishPack,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    await act(async () => {
      findButton(/导入到当前资源库/)?.click();
    });

    const eaglePackBtn = findButton(/从 Eagle 素材包导入/);
    const billfishPackBtn = findButton(/从 Billfish 素材包导入/);
    const eagleLibBtn = findButton(/从 Eagle 资源库导入/);
    const billfishLibBtn = findButton(/从 Billfish 资源库导入/);
    expect(eaglePackBtn).toBeDefined();
    expect(billfishPackBtn).toBeDefined();
    expect(eagleLibBtn).toBeDefined();
    expect(billfishLibBtn).toBeDefined();
    expect(eaglePackBtn?.textContent).not.toMatch(/[（(]/);
    expect(eagleLibBtn?.textContent).not.toMatch(/[（(]/);

    for (const source of [/从 Eagle 素材包导入/, /从 Billfish 素材包导入/]) {
      await act(async () => { findButton(source)?.click(); });
      await act(async () => { findButton(/选择并导入/)?.click(); });
    }
    expect(onImportEaglePack).toHaveBeenCalledTimes(1);
    expect(onImportBillfishPack).toHaveBeenCalledTimes(1);
  });
});

describe("OpenLibraryChooserDialog", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("keeps Eagle and Billfish collapsed until 迁移创建资源库 is expanded", async () => {
    const onOpenSerpent = vi.fn();
    const onOpenEagle = vi.fn();
    const onOpenBillfish = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(OpenLibraryChooserDialog, {
            open: true,
            onOpenSerpent,
            onOpenSyncLibrary: vi.fn(),
            onOpenEagle,
            onOpenBillfish,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    expect(findButton(/从 Eagle 资源库迁移/)).toBeUndefined();
    const serpent = findButton(/打开 Serpent 资源库/);
    expect(serpent).toBeDefined();

    const disclosure = findButton(/迁移创建资源库/);
    expect(disclosure).toBeDefined();

    await act(async () => {
      disclosure?.click();
    });

    const eagle = findButton(/从 Eagle 资源库迁移/);
    expect(eagle).toBeDefined();
    expect(eagle?.className).toContain("secondary-button");
    const billfish = findButton(/从 Billfish 资源库迁移/);
    expect(billfish?.disabled).toBe(false);

    await act(async () => {
      billfish?.click();
    });
    expect(onOpenBillfish).toHaveBeenCalledTimes(1);
    expect(onOpenEagle).not.toHaveBeenCalled();

    await act(async () => {
      serpent?.click();
    });
    expect(onOpenSerpent).toHaveBeenCalledTimes(1);
    expect(onOpenEagle).not.toHaveBeenCalled();
    expect(onOpenBillfish).toHaveBeenCalledTimes(1);
  });

  it("offers 打开同步资源库 as a top-level open action", async () => {
    const onOpenSerpent = vi.fn();
    const onOpenSyncLibrary = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(OpenLibraryChooserDialog, {
            open: true,
            onOpenSerpent,
            onOpenSyncLibrary,
            onOpenEagle: vi.fn(),
            onOpenBillfish: vi.fn(),
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    const sync = findButton(/打开同步资源库/);
    expect(sync).toBeDefined();
    expect(sync?.className).toContain("secondary-button");
    expect(sync?.dataset.hoverTip).toContain("WebDAV");
    expect(findButton(/从 Eagle 资源库迁移/)).toBeUndefined();

    await act(async () => {
      sync?.click();
    });
    expect(onOpenSyncLibrary).toHaveBeenCalledTimes(1);
    expect(onOpenSerpent).not.toHaveBeenCalled();
  });

  it("renders 10+ recent libraries and forwards open/forget actions", async () => {
    const onOpenRecent = vi.fn();
    const onForgetRecent = vi.fn();
    const recentLibraries = Array.from({ length: 12 }, (_, index) => ({
      path: `/libraries/recent-${index}`,
      name: `Library ${index}`,
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(OpenLibraryChooserDialog, {
            open: true,
            onOpenSerpent: vi.fn(),
            onOpenSyncLibrary: vi.fn(),
            onOpenEagle: vi.fn(),
            onOpenBillfish: vi.fn(),
            recentLibraries,
            onOpenRecent,
            onForgetRecent,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const rows = container.querySelectorAll(".create-dialog-recent-row");
    expect(rows).toHaveLength(12);

    await act(async () => {
      rows[10]?.querySelector<HTMLButtonElement>(".create-dialog-recent-open")?.click();
    });
    expect(onOpenRecent).toHaveBeenCalledWith("/libraries/recent-10");

    await act(async () => {
      rows[2]?.querySelector<HTMLElement>(".create-dialog-recent-forget")?.click();
    });
    expect(onForgetRecent).toHaveBeenCalledWith("/libraries/recent-2");
    expect(onOpenRecent).toHaveBeenCalledTimes(1);
  });
});
