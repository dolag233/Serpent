import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";

import {
  assetCard,
  electronLaunchEnv,
  importFilesThroughBridge,
  resolveElectronExecutablePath,
  usesInAppMainMenuShell,
  waitForLibraryLoadingToFinish,
} from "./electron-test-helpers";

test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 12_000 });

function launchApp(
  temporaryRoot: string,
  libraryPath: string,
  importFiles: string,
  extraEnv: Record<string, string> = {},
) {
  const applicationDirectory =
    process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
  return electron.launch({
    args: [applicationDirectory],
    cwd: applicationDirectory,
    executablePath: resolveElectronExecutablePath(),
    env: electronLaunchEnv({
      SERPENT_E2E: "1",
      SERPENT_E2E_CREATE_PARENT_PATH: temporaryRoot,
      SERPENT_E2E_OPEN_LIBRARY_PATH: libraryPath,
      SERPENT_E2E_USER_DATA_PATH: path.join(temporaryRoot, "user-data"),
      SERPENT_E2E_IMPORT_FILES: importFiles,
      ...extraEnv,
    }),
  });
}

function getWorkspacePages(app: ElectronApplication): Page[] {
  const result: Page[] = [];
  for (const page of app.windows()) {
    if (page.isClosed()) continue;
    try {
      const url = page.url();
      if (url.includes("main_window") && !url.includes("offscreen-thumbnail")) {
        result.push(page);
      }
    } catch {
      // Ignore closing/offscreen pages.
    }
  }
  return result;
}

async function countLiveWorkspaceWindows(
  app: ElectronApplication,
): Promise<number> {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().filter(
      (w) =>
        !w.isDestroyed() &&
        w.isVisible() &&
        w.webContents.getURL().includes("main_window") &&
        !w.webContents.getURL().includes("offscreen-thumbnail"),
    ).length,
  );
}

async function waitForNextWorkspacePage(
  app: ElectronApplication,
  existingPages: readonly Page[],
): Promise<Page> {
  const known = new Set(existingPages);
  let found: Page | undefined;
  await expect
    .poll(
      () => {
        const current = getWorkspacePages(app);
        found = current.find((candidate) => !known.has(candidate));
        return Boolean(found);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const page = found!;
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator(".app-shell")).toBeVisible({ timeout: 15_000 });
  await waitForLibraryLoadingToFinish(page);
  return page;
}

async function createLibrary(window: Page, name: string) {
  await window.getByRole("button", { name: "创建资源库" }).click();
  await window.getByRole("textbox", { name: "名称" }).fill(name);
  await window.getByRole("button", { name: "创建", exact: true }).click();
  await expect(
    window.getByRole("button", { name: `当前资源库 ${name}` }),
  ).toBeVisible({ timeout: 15_000 });
  await waitForLibraryLoadingToFinish(window);
}

function folderRow(window: Page, name: string) {
  const escapedName = name.replace(/["\\]/gu, "\\$&");
  return window.locator(
    `.navigation-pane button.nav-row[data-nav-folder-kind="managed"][data-hover-tip="${escapedName}"]`,
  );
}

async function createFolder(window: Page, name: string) {
  await window.getByRole("button", { name: "添加文件夹" }).click();
  const input = window.locator(".nav-inline-edit input");
  await expect(input).toBeVisible();
  await input.fill(name);
  await input.press("Enter");
  await expect(folderRow(window, name)).toBeVisible({ timeout: 10_000 });
}

test("supports single-process multi-window creation, tab tear-off & docking, viewer transfer, pin/compact grip, cross-window asset DnD, live sync, viewer external-trash banner, and shared undo", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "serpent-e2e-multiwin-"));
  const libraryPath = path.join(tempRoot, "ArtLibrary.serpent");
  const heroPng = path.join(tempRoot, "hero.png");
  const propPng = path.join(tempRoot, "prop.png");
  writeFileSync(
    heroPng,
    await sharp({
      create: {
        width: 96,
        height: 72,
        channels: 3,
        background: { r: 68, g: 132, b: 235 },
      },
    })
      .png()
      .toBuffer(),
  );
  writeFileSync(
    propPng,
    await sharp({
      create: {
        width: 96,
        height: 72,
        channels: 3,
        background: { r: 236, g: 126, b: 66 },
      },
    })
      .png()
      .toBuffer(),
  );

  let app: ElectronApplication | undefined;
  try {
    app = await launchApp(
      tempRoot,
      libraryPath,
      `${heroPng}${path.delimiter}${propPng}`,
    );

    const winA = await waitForNextWorkspacePage(app, []);
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.isVisible(),
      );
      main?.setBounds({ x: 40, y: 40, width: 880, height: 700 });
    });

    // 1. Dynamic OS window title before and after opening library
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toContain("未打开资源库 — Serpent");

    await createLibrary(winA, "美术库");
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toBe("所有资产 — 美术库 — Serpent");

    await createFolder(winA, "角色设定");
    await createFolder(winA, "环境概念");
    await importFilesThroughBridge(winA, "角色设定");

    await folderRow(winA, "角色设定").click();
    await expect(assetCard(winA, "hero.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winA, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toBe("角色设定 — 美术库 — Serpent");

    // 2. Context menu "在新窗口中打开" on "环境概念" folder -> spawns Window B with Back history base
    const beforeOpenNew = getWorkspacePages(app);
    await folderRow(winA, "环境概念").click({ button: "right" });
    await winA.getByRole("menuitem", { name: "在新窗口中打开" }).click();

    const winB = await waitForNextWorkspacePage(app, beforeOpenNew);
    const winBWindowId = await winB.evaluate(async () => {
      const boot = await (
        window as unknown as {
          serpent: {
            shell: {
              getWindowBootstrap(): Promise<{ windowId: number } | null>;
            };
          };
        }
      ).serpent.shell.getWindowBootstrap();
      return boot?.windowId ?? -1;
    });
    expect(winBWindowId).toBeGreaterThan(0);

    await app.evaluate(({ BrowserWindow }, targetId) => {
      BrowserWindow.fromId(targetId)?.setBounds({
        x: 960,
        y: 60,
        width: 880,
        height: 700,
      });
    }, winBWindowId);

    await expect
      .poll(() => winB.title(), { timeout: 10_000 })
      .toBe("环境概念 — 美术库 — Serpent");
    await expect(winB.getByRole("button", { name: "后退" })).toBeEnabled();

    // 3. Tear off Tab #2 (>=36px) with open AssetPreviewModal -> spawns Window C preserving viewer state
    await winA.locator(".workspace-tab-add").click();
    await expect(winA.locator(".workspace-tab")).toHaveCount(2);
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toBe("所有资产（共 2 个标签）— 美术库 — Serpent");

    await folderRow(winA, "角色设定").click();
    await expect(assetCard(winA, "hero.png")).toBeVisible({ timeout: 10_000 });
    await assetCard(winA, "hero.png").dblclick();
    await expect(winA.locator(".preview-modal")).toBeVisible({ timeout: 10_000 });
    await expect(
      winA
        .locator(".preview-modal .zoomable-image-stage, .preview-modal img")
        .first(),
    ).toBeVisible({ timeout: 10_000 });

    const pagesBeforeTearOff = getWorkspacePages(app);
    const secondTabBox = await winA
      .locator(".workspace-tab")
      .nth(1)
      .boundingBox();
    expect(secondTabBox).not.toBeNull();
    const startX = Math.round(secondTabBox!.x + secondTabBox!.width / 2);
    const startY = Math.round(secondTabBox!.y + secondTabBox!.height / 2);

    await winA.mouse.move(startX, startY);
    await winA.mouse.down();
    await winA.mouse.move(startX + 12, startY + 90, { steps: 6 });
    await expect(winA.locator(".workspace-tab-tearoff-preview")).toBeVisible();
    await winA.mouse.up();

    const winC = await waitForNextWorkspacePage(app, pagesBeforeTearOff);
    await expect(winA.locator(".workspace-tab")).toHaveCount(1);
    await expect(winC.locator(".preview-modal")).toBeVisible({ timeout: 15_000 });
    await expect(
      winC
        .locator(".preview-modal .zoomable-image-stage, .preview-modal img")
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    await winC.keyboard.press("Escape");
    await expect(winC.locator(".preview-modal")).toBeHidden({ timeout: 10_000 });

    const winCId = await winC.evaluate(async () => {
      const boot = await (
        window as unknown as {
          serpent: {
            shell: {
              getWindowBootstrap(): Promise<{ windowId: number } | null>;
            };
          };
        }
      ).serpent.shell.getWindowBootstrap();
      return boot?.windowId ?? -1;
    });

    // 4. Single-tab empty-screen drop (`D-01 = Option A`) relocates Window C directly without duplicating
    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)?.setBounds({
        x: 140,
        y: 460,
        width: 760,
        height: 520,
      });
    }, winCId);
    const boundsBeforeMove = await app.evaluate(({ BrowserWindow }, id) => {
      return BrowserWindow.fromId(id)?.getBounds() ?? null;
    }, winCId);

    const soleTabBox = await winC.locator(".workspace-tab").first().boundingBox();
    expect(soleTabBox).not.toBeNull();
    await winC.mouse.move(
      Math.round(soleTabBox!.x + soleTabBox!.width / 2),
      Math.round(soleTabBox!.y + soleTabBox!.height / 2),
    );
    await winC.mouse.down();
    await winC.mouse.move(
      Math.round(soleTabBox!.x + soleTabBox!.width / 2 + 180),
      Math.round(soleTabBox!.y + soleTabBox!.height / 2 + 80),
      { steps: 6 },
    );
    await winC.mouse.up();

    await expect
      .poll(
        async () => {
          const nextBounds = await app!.evaluate(({ BrowserWindow }, id) => {
            return BrowserWindow.fromId(id)?.getBounds() ?? null;
          }, winCId);
          return nextBounds ? nextBounds.x !== boundsBeforeMove?.x : false;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(await countLiveWorkspaceWindows(app)).toBe(3);

    // 5. Cross-window tab dock/merge: drag Tab #2 from Window C onto Window A's top tab bar -> slot highlights & merges
    await winC.locator(".workspace-tab-add").click();
    await expect(winC.locator(".workspace-tab")).toHaveCount(2);

    const winATabBarTarget = await app.evaluate(({ BrowserWindow }) => {
      const first = BrowserWindow.getAllWindows()
        .filter((w) => !w.isDestroyed() && w.isVisible())
        .sort((a, b) => a.id - b.id)[0]!;
      const cb = first.getContentBounds();
      return { screenX: cb.x + 280, screenY: cb.y + 18 };
    });
    const winCContentOrigin = await app.evaluate(({ BrowserWindow }, id) => {
      const cb = BrowserWindow.fromId(id)!.getContentBounds();
      return { x: cb.x, y: cb.y };
    }, winCId);

    const targetClientXInC = winATabBarTarget.screenX - winCContentOrigin.x;
    const targetClientYInC = winATabBarTarget.screenY - winCContentOrigin.y;
    const cTabBox2 = await winC.locator(".workspace-tab").nth(1).boundingBox();
    expect(cTabBox2).not.toBeNull();
    const cStartX = Math.round(cTabBox2!.x + cTabBox2!.width / 2);
    const cStartY = Math.round(cTabBox2!.y + cTabBox2!.height / 2);

    await winC.evaluate(
      ({ sx, sy, tx, ty }) => {
        const tabEl = document.querySelectorAll<HTMLElement>(".workspace-tab")[1]!;
        const fire = (type: string, cx: number, cy: number) => {
          tabEl.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 7,
              button: 0,
              buttons: 1,
              clientX: cx,
              clientY: cy,
              screenX: cx,
              screenY: cy,
            }),
          );
        };
        fire("pointerdown", sx, sy);
        fire("pointermove", sx, sy + 64);
        fire("pointermove", tx, ty);
      },
      {
        sx: cStartX,
        sy: cStartY,
        tx: targetClientXInC,
        ty: targetClientYInC,
      },
    );

    await expect(winA.locator(".workspace-tab-drop-slot")).toBeVisible({
      timeout: 10_000,
    });

    await winC.evaluate(
      ({ tx, ty }) => {
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            button: 0,
            buttons: 0,
            clientX: tx,
            clientY: ty,
            screenX: tx,
            screenY: ty,
          }),
        );
      },
      { tx: targetClientXInC, ty: targetClientYInC },
    );

    await expect(winA.locator(".workspace-tab")).toHaveCount(2, {
      timeout: 10_000,
    });
    await expect(winC.locator(".workspace-tab")).toHaveCount(1, {
      timeout: 10_000,
    });

    // 6. Cross-window asset card drag-and-drop (Window A "角色设定" -> Window B "环境概念"), live sync, and shared Ctrl+Z Undo!
    await folderRow(winA, "角色设定").click();
    await expect(assetCard(winA, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winB, "prop.png")).toHaveCount(0);

    await assetCard(winA, "prop.png").evaluate((el) => {
      const dt = new DataTransfer();
      el.dispatchEvent(
        new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        }),
      );
    });

    await expect
      .poll(
        async () => {
          await winB.locator(".workspace-canvas").evaluate((el) => {
            const dt = new DataTransfer();
            el.dispatchEvent(
              new DragEvent("dragover", {
                bubbles: true,
                cancelable: true,
                clientX: 260,
                clientY: 220,
                dataTransfer: dt,
              }),
            );
          });
          return winB.locator(".cross-window-asset-drop-badge").count();
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    await expect(winB.locator(".cross-window-asset-drop-badge")).toContainText(
      "环境概念",
    );

    await winB.locator(".workspace-canvas").evaluate((el) => {
      const dt = new DataTransfer();
      el.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          clientX: 260,
          clientY: 220,
          dataTransfer: dt,
        }),
      );
    });

    await assetCard(winA, "prop.png")
      .first()
      .evaluate((el) => {
        const dt = new DataTransfer();
        el.dispatchEvent(
          new DragEvent("dragend", {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          }),
        );
      })
      .catch(() => undefined);

    await expect(assetCard(winB, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winA, "prop.png")).toHaveCount(0, {
      timeout: 10_000,
    });

    // Shared process-wide Ctrl+Z Undo from Window B restores `prop.png` back to "角色设定" across all windows!
    const undoChord = process.platform === "darwin" ? "Meta+z" : "Control+z";
    await winB.keyboard.press(undoChord);
    await expect(assetCard(winA, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winB, "prop.png")).toHaveCount(0, {
      timeout: 10_000,
    });

    // 7. Live sync protection for open viewer: trash `hero.png` in Window A while open in Window B's viewer -> banner + `立即还原`
    await folderRow(winB, "角色设定").click();
    await expect(assetCard(winB, "hero.png")).toBeVisible({ timeout: 10_000 });
    await assetCard(winB, "hero.png").dblclick();
    await expect(winB.locator(".preview-modal")).toBeVisible({ timeout: 10_000 });

    await assetCard(winA, "hero.png").click({ button: "right" });
    await winA.getByRole("menuitem", { name: "移入回收站" }).click();
    await expect(assetCard(winA, "hero.png")).toHaveCount(0, {
      timeout: 10_000,
    });

    await expect(winB.locator(".preview-modal")).toBeVisible();
    const banner = winB.locator(".preview-external-status-banner");
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText("另一窗口");
    await banner.getByRole("button", { name: "立即还原" }).click();

    await expect(banner).toBeHidden({ timeout: 10_000 });
    await expect(assetCard(winA, "hero.png")).toBeVisible({ timeout: 10_000 });
    await winB.keyboard.press("Escape");
    await expect(winB.locator(".preview-modal")).toBeHidden({ timeout: 10_000 });

    // 8. Top-bar right `置顶固定` (Always-on-Top) pin button + compact 380x280px >=36x28px blank drag grip & tab >=24x24px
    const pinButton = winB.locator(".window-pin-toggle");
    await expect(pinButton).toBeVisible();
    await expect(pinButton).toHaveAttribute("aria-pressed", "false");
    await pinButton.click();
    await expect(pinButton).toHaveAttribute("aria-pressed", "true");
    const isPinnedInMain = await app.evaluate(({ BrowserWindow }, id) => {
      return BrowserWindow.fromId(id)?.isAlwaysOnTop() ?? false;
    }, winBWindowId);
    expect(isPinnedInMain).toBe(true);

    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)?.setBounds({
        x: 960,
        y: 80,
        width: 380,
        height: 280,
      });
    }, winBWindowId);
    await expect
      .poll(() => winB.evaluate(() => window.innerWidth), { timeout: 10_000 })
      .toBeLessThanOrEqual(400);
    await expect(
      winB.locator(".app-shell.left-collapsed.right-collapsed"),
    ).toBeVisible({ timeout: 5_000 });

    const compactMetrics = await winB.evaluate(() => {
      const tab = document.querySelector<HTMLElement>(".workspace-tab");
      const grip = document.querySelector<HTMLElement>(
        '[data-testid="workspace-tabs-window-grip"]',
      );
      const pin = document.querySelector<HTMLElement>(".window-pin-toggle");
      const tabRect = tab?.getBoundingClientRect();
      const gripRect = grip?.getBoundingClientRect();
      const pinRect = pin?.getBoundingClientRect();
      return {
        tabWidth: tabRect ? Math.round(tabRect.width) : 0,
        tabHeight: tabRect ? Math.round(tabRect.height) : 0,
        gripWidth: gripRect ? Math.round(gripRect.width) : 0,
        gripHeight: gripRect ? Math.round(gripRect.height) : 0,
        gripRight: gripRect ? Math.round(gripRect.right) : 0,
        pinLeft: pinRect ? Math.round(pinRect.left) : 0,
        pinWidth: pinRect ? Math.round(pinRect.width) : 0,
      };
    });
    expect(compactMetrics.tabWidth).toBeGreaterThanOrEqual(24);
    expect(compactMetrics.tabHeight).toBeGreaterThanOrEqual(24);
    expect(compactMetrics.gripWidth).toBeGreaterThanOrEqual(36);
    expect(compactMetrics.gripHeight).toBeGreaterThanOrEqual(28);
    expect(compactMetrics.pinWidth).toBeGreaterThanOrEqual(24);
    expect(compactMetrics.gripRight).toBeLessThanOrEqual(
      compactMetrics.pinLeft + 2,
    );

    // 9. `主菜单 → 窗口 → 新建窗口` opens a cascaded window sharing the open library
    if (usesInAppMainMenuShell()) {
      const beforeMenuNew = getWorkspacePages(app);
      await winA.getByRole("button", { name: "主菜单" }).click();
      await winA.getByRole("menuitem", { name: "窗口", exact: true }).hover();
      await winA.getByRole("menuitem", { name: "新建窗口" }).click();
      const winD = await waitForNextWorkspacePage(app, beforeMenuNew);
      await expect
        .poll(() => winD.title(), { timeout: 10_000 })
        .toBe("所有资产 — 美术库 — Serpent");
      expect(await countLiveWorkspaceWindows(app)).toBe(4);
    }
  } finally {
    if (app) {
      await Promise.race([
        app.close().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 4000)).then(() => {
          try {
            app?.process().kill("SIGKILL");
          } catch {
            // Best-effort cleanup.
          }
        }),
      ]);
    }
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});
