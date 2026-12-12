import { describe, expect, it } from "vitest";

import {
  clampWindowBoundsToDisplays,
  computeCascadedNewWindowBounds,
  computeTearOffWindowBounds,
  formatWorkspaceWindowTitle,
  isCompactOrPinnedReferenceWindow,
  type ScreenWorkArea,
} from "../../src/shared/multi-window";
import {
  parseWindowAlwaysOnTopStateEvent,
  parseWindowControlRequest,
  parseWindowControlResult,
  shouldHideWindowOnClose,
} from "../../src/shared/window-controls";

describe("single-process multi-window shared helpers", () => {
  const primaryDisplay: ScreenWorkArea = {
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
  };
  const secondaryDisplay: ScreenWorkArea = {
    x: 1920,
    y: 0,
    width: 2560,
    height: 1440,
  };

  it("formats OS-level window titles with active directory/tab name at index 0", () => {
    expect(
      formatWorkspaceWindowTitle({
        activeTabTitle: null,
        tabCount: 1,
        libraryName: null,
        locale: "zh-CN",
      }),
    ).toBe("未打开资源库 — Serpent");
    expect(
      formatWorkspaceWindowTitle({
        activeTabTitle: null,
        tabCount: 1,
        libraryName: null,
        locale: "en",
      }),
    ).toBe("No Library Open — Serpent");

    expect(
      formatWorkspaceWindowTitle({
        activeTabTitle: "金属贴图",
        tabCount: 1,
        libraryName: "材质总库",
        locale: "zh-CN",
      }),
    ).toBe("金属贴图 — 材质总库 — Serpent");

    expect(
      formatWorkspaceWindowTitle({
        activeTabTitle: "角色三视图",
        tabCount: 4,
        libraryName: "项目甲",
        locale: "zh-CN",
      }),
    ).toBe("角色三视图（共 4 个标签）— 项目甲 — Serpent");

    expect(
      formatWorkspaceWindowTitle({
        activeTabTitle: "Characters",
        tabCount: 3,
        libraryName: "Studio Assets",
        locale: "en",
      }),
    ).toBe("Characters (3 tabs) — Studio Assets — Serpent");
  });

  it("identifies compact or Always-on-Top floating reference windows", () => {
    expect(
      isCompactOrPinnedReferenceWindow({ alwaysOnTop: true, innerWidth: 1280 }),
    ).toBe(true);
    expect(
      isCompactOrPinnedReferenceWindow({ alwaysOnTop: false, innerWidth: 680 }),
    ).toBe(true);
    expect(
      isCompactOrPinnedReferenceWindow({ alwaysOnTop: false, innerWidth: 380 }),
    ).toBe(true);
    expect(
      isCompactOrPinnedReferenceWindow({ alwaysOnTop: false, innerWidth: 681 }),
    ).toBe(false);
  });

  it("migrates off-screen windows back into primary display workArea when external display is unplugged", () => {
    const onSecondary = { x: 2200, y: 120, width: 1200, height: 800 };
    // While secondary display is connected, bounds stay on secondary display.
    expect(
      clampWindowBoundsToDisplays(
        onSecondary,
        [primaryDisplay, secondaryDisplay],
        primaryDisplay,
      ),
    ).toEqual(onSecondary);

    // Once secondary display is unplugged, window migrates inside primary display.
    const migrated = clampWindowBoundsToDisplays(
      onSecondary,
      [primaryDisplay],
      primaryDisplay,
    );
    expect(migrated.x).toBeGreaterThanOrEqual(primaryDisplay.x);
    expect(migrated.y).toBeGreaterThanOrEqual(primaryDisplay.y);
    expect(migrated.x + migrated.width).toBeLessThanOrEqual(
      primaryDisplay.x + primaryDisplay.width,
    );
    expect(migrated.y + migrated.height).toBeLessThanOrEqual(
      primaryDisplay.y + primaryDisplay.height,
    );
  });

  it("cascades new windows by +24px and folds back inside screen bounds near bottom-right", () => {
    const cascaded = computeCascadedNewWindowBounds(
      { x: 100, y: 80, width: 1200, height: 800 },
      [primaryDisplay],
      primaryDisplay,
    );
    expect(cascaded).toEqual({ x: 124, y: 104, width: 1200, height: 800 });

    const nearCorner = computeCascadedNewWindowBounds(
      { x: 710, y: 270, width: 1200, height: 800 },
      [primaryDisplay],
      primaryDisplay,
    );
    expect(nearCorner.x + nearCorner.width).toBeLessThanOrEqual(1920);
    expect(nearCorner.y + nearCorner.height).toBeLessThanOrEqual(1080);
    expect(nearCorner.x).toBe(24);
    expect(nearCorner.y).toBe(24);
  });

  it("aligns torn-off window first tab center to drop screen coordinates", () => {
    const torn = computeTearOffWindowBounds({
      dropScreenX: 2500,
      dropScreenY: 300,
      width: 1000,
      height: 700,
      firstTabCenterOffsetX: 240,
      firstTabCenterOffsetY: 22,
      displays: [primaryDisplay, secondaryDisplay],
      primaryWorkArea: primaryDisplay,
    });
    expect(torn).toEqual({
      x: 2260,
      y: 278,
      width: 1000,
      height: 700,
    });
  });

  it("supports always-on-top window control and graded Windows tray close rule", () => {
    expect(
      parseWindowControlRequest({ action: "always-on-top-toggle" }),
    ).toEqual({ action: "always-on-top-toggle" });
    expect(
      parseWindowControlResult({
        ok: true,
        maximized: false,
        alwaysOnTop: true,
      }),
    ).toEqual({
      ok: true,
      maximized: false,
      alwaysOnTop: true,
    });
    expect(
      parseWindowAlwaysOnTopStateEvent({
        type: "shell.window.always-on-top",
        alwaysOnTop: true,
      }),
    ).toEqual({
      type: "shell.window.always-on-top",
      alwaysOnTop: true,
    });

    // Multi-window close grading: secondary windows destroy directly on win32;
    // only the last remaining visible window hides to the Windows tray.
    expect(shouldHideWindowOnClose("win32", 2)).toBe(false);
    expect(shouldHideWindowOnClose("win32", 3)).toBe(false);
    expect(shouldHideWindowOnClose("win32", 1)).toBe(true);
    expect(shouldHideWindowOnClose("darwin", 1)).toBe(false);
    expect(shouldHideWindowOnClose("linux", 1)).toBe(false);
  });
});
