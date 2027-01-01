import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { resolveElectronExecutablePath } from "./electron-test-helpers";

test.describe.configure({ timeout: 120_000 });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_ALT = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function withTagLibrary(run: (fixture: {
  application: ElectronApplication; window: Page; source: Locator; target: Locator; inspector: Locator;
}) => Promise<void>) {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), "serpent-tag-copy-"));
  const libraryName = "Tag copy test";
  const sourcePath = path.join(temporaryRoot, "source.png");
  const targetPath = path.join(temporaryRoot, "target.png");
  writeFileSync(sourcePath, PNG);
  writeFileSync(targetPath, PNG_ALT);
  const applicationDirectory = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
  const application = await electron.launch({
    args: [applicationDirectory],
    cwd: applicationDirectory,
    executablePath: resolveElectronExecutablePath(),
    env: {
      ...process.env,
      SERPENT_E2E: "1",
      SERPENT_E2E_CREATE_PARENT_PATH: temporaryRoot,
      SERPENT_E2E_OPEN_LIBRARY_PATH: path.join(temporaryRoot, libraryName),
      SERPENT_E2E_IMPORT_FILES: [sourcePath, targetPath].join(path.delimiter),
      SERPENT_E2E_USER_DATA_PATH: path.join(temporaryRoot, "user-data"),
    },
  });
  try {
    const window = await application.firstWindow();
    await window.getByRole("button", { name: "创建资源库" }).click();
    await window.getByRole("textbox", { name: "名称" }).fill(libraryName);
    await window.getByRole("button", { name: "创建", exact: true }).click();
    await window.getByRole("button", { name: "导入文件", exact: true }).first().click();
    const source = window.locator('[data-asset-name="source.png"]');
    const target = window.locator('[data-asset-name="target.png"]');
    await expect(source).toBeVisible({ timeout: 10_000 });
    await expect(target).toBeVisible({ timeout: 10_000 });
    await window.keyboard.press("Escape");
    await source.click();
    await expect(source).toHaveAttribute("aria-pressed", "true");
    await expect(target).toHaveAttribute("aria-pressed", "false");

    const inspector = window.locator(".inspector-pane");
    await inspector.getByRole("button", { name: "添加标签" }).click();
    await run({ application, window, source, target, inspector });
  } finally {
    await application.close();
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

test("copies selected Inspector tags to another asset", async () => {
  await withTagLibrary(async ({ application, window, target, inspector }) => {
    await inspector.getByRole("combobox", { name: "添加标签" }).fill("Landscape,Portrait,Texture");
    await inspector.getByRole("combobox", { name: "添加标签" }).press("Enter");
    await expect(inspector.locator(".inspector-tag-chip")).toHaveCount(3);

    await inspector.getByRole("button", { name: "添加标签" }).click();
    const inputBox = await inspector.locator(".tag-input-wrapper").boundingBox();
    const firstTagBox = await inspector.locator(".inspector-tag-chip").first().boundingBox();
    expect(inputBox?.y).toBeLessThan(firstTagBox?.y ?? 0);
    await inspector.getByRole("combobox", { name: "添加标签" }).press("Escape");

    const labels = inspector.locator(".inspector-tag-label");
    await labels.first().click();
    await labels.nth(2).click({ modifiers: ["Shift"] });
    await expect(labels.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(labels.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(labels.nth(2)).toHaveAttribute("aria-pressed", "true");

    // A drag from one chip across the row replaces the previous selection.
    const first = await labels.first().boundingBox();
    const middle = await labels.nth(1).boundingBox();
    const last = await labels.nth(2).boundingBox();
    if (!first || !middle || !last) throw new Error("Tag chips were not laid out.");
    await window.mouse.move(Math.min(first.x, middle.x, last.x) + 1, Math.min(first.y, middle.y, last.y) + 1);
    await window.mouse.down();
    await window.mouse.move(Math.max(first.x + first.width, middle.x + middle.width, last.x + last.width) - 1,
      Math.max(first.y + first.height, middle.y + middle.height, last.y + last.height) - 1, { steps: 6 });
    await window.mouse.up();
    await expect(labels.nth(1)).toHaveAttribute("aria-pressed", "true");
    // Modifier-click now filters; modifier-drag still toggles tag selection.
    const toggleModifier = process.platform === "darwin" ? "Meta" : "Control";
    await window.keyboard.down(toggleModifier);
    try {
      await window.mouse.move(middle.x + 1, middle.y + 1);
      await window.mouse.down();
      await window.mouse.move(middle.x + middle.width - 1, middle.y + middle.height - 1, { steps: 6 });
      await window.mouse.up();
    } finally { await window.keyboard.up(toggleModifier); }
    await expect(labels.nth(1)).toHaveAttribute("aria-pressed", "false");
    await expect(labels.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(labels.nth(2)).toHaveAttribute("aria-pressed", "true");
    await labels.first().click({ button: "right" });
    await window.getByText("复制选中标签", { exact: true }).click();
    await window.evaluate(() => navigator.clipboard.writeText('sentinel'));
    await labels.first().focus();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+c" : "Control+c");
    await expect.poll(() => window.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, "\n"))).toBe("Landscape\nTexture");
    await target.click();
    await inspector.locator(".tag-chips-container").focus();
    // The hidden window does not receive Chromium's reserved paste key from
    // CDP; invoke the real menu item that owns the native accelerator instead.
    await application.evaluate(({ Menu, BrowserWindow }) => {
      const menu = Menu.getApplicationMenu();
      const item = menu?.getMenuItemById(process.platform === 'darwin' ? 'edit.paste' : 'shortcut.asset.paste.0');
      const browser = BrowserWindow.getAllWindows().find(candidate => new URL(candidate.webContents.getURL() || 'about:blank').pathname.endsWith('/main_window/index.html'));
      if (!item) throw new Error('The native paste command is unavailable.');
      if (!browser) throw new Error('The tag window is unavailable.');
      item.click(item, browser, {} as Electron.KeyboardEvent);
    });
    await expect(inspector.locator(".inspector-tag-chip")).toHaveCount(2);
    await expect(inspector.locator(".inspector-tag-chip", { hasText: "Landscape" })).toBeVisible();
    await expect(inspector.locator(".inspector-tag-chip", { hasText: "Texture" })).toBeVisible();
  });
});

test("sidebar tag branches support recursive browsing, search, sorting and child creation", async () => {
  await withTagLibrary(async ({ window, source, target, inspector }) => {
    const input = inspector.getByRole("combobox", { name: "添加标签" });
    await input.fill("城市/上海,动效/英超,城市/上海/夜景");
    await input.press("Enter");
    await expect(inspector.locator(".inspector-tag-chip")).toHaveCount(3);
    await target.click();
    await inspector.getByRole("button", { name: "添加标签" }).click();
    const tree = inspector.locator(".tag-suggestions-dropdown");
    const font = await tree.locator(".tag-suggestion-item").first().evaluate(el => getComputedStyle(el).fontSize);
    await expect(tree.locator(".tag-path-toggle").first()).toHaveCSS("font-size", font);
    await input.fill("城市,城市风光");
    await input.press("Enter");
    await expect(inspector.locator(".inspector-tag-chip")).toHaveCount(2);
    const row = (name: string) => window.locator(".nav-row").filter({ has: window.getByText(name, { exact: true }) });
    await expect(row("城市").locator(".nav-count")).toHaveText("2");
    await expect(row("城市/上海").locator(".nav-count")).toHaveText("1");
    await row("动效").click();
    await expect(target).toHaveCount(0);
    await expect(source).toBeVisible();
    await row("城市").click();
    await expect(target).toBeVisible();
    await expect(source).toBeVisible();
    await window.getByRole("button", { name: "包含子标签" }).click();
    await expect(source).toHaveCount(0);
    await expect(target).toBeVisible();
    const section = window.locator(".nav-section").filter({ has: row("城市") });
    await section.getByRole("button", { name: "搜索标签" }).click();
    const search = section.getByRole("textbox", { name: "搜索标签" });
    await search.fill("夜景");
    await expect(row("动效")).toHaveCount(0);
    await expect(row("城市/上海/夜景")).toBeVisible();
    await search.press("Escape");
    const divider = window.locator(".panel-resizer-nav");
    const edge = await divider.boundingBox();
    if (!edge) throw new Error("Missing navigation divider");
    await row("城市").click({ button: "right", position: { x: 150, y: 12 } });
    const menu = window.locator(".context-menu");
    await expect(menu.getByText("包含子标签")).toHaveCount(0);
    await expect(menu.getByText("F2")).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /删除/ }).locator("svg")).toBeVisible();
    const bounds = await menu.boundingBox();
    if (!bounds) throw new Error("Missing tag menu");
    const x = edge.x + edge.width / 2;
    const y = bounds.y + bounds.height / 2;
    await window.mouse.move(x, y);
    expect(await window.evaluate(({ x, y }) =>
      !!document.elementFromPoint(x, y)?.closest(".context-menu"), { x, y })).toBe(true);
    await menu.getByRole("menuitem", { name: /删除/ }).click();
    const dialog = window.locator(".create-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await row("城市").press("F2");
    const rename = section.getByRole("textbox", { name: "新标签名称" });
    await expect(rename).toHaveValue("城市");
    await rename.press("Escape");
    await row("动效").click({ button: "right" });
    await window.getByText("创建子标签", { exact: true }).click();
    const draft = window.getByRole("textbox", { name: "新标签名称" });
    await expect(draft).toHaveValue("动效/");
    await draft.fill("动效/篮球");
    await draft.press("Enter");
    await expect(row("动效/篮球")).toBeVisible();
    const sort = section.getByRole("button", { name: "排序方式" });
    await sort.click();
    await window.locator(".sort-mode-option").getByText("数量", { exact: true }).click();
    await sort.click();
    await window.locator(".sort-mode-order-option").last().click();
    await expect(section.locator(".nav-row-label").first()).toHaveText("城市");
    await window.locator('.dimension-filter-btn[data-hover-tip="标签"]').first().click({timeout:3000});
    await expect(window.locator(".filter-tag-options").first()).toBeVisible();
    const options = window.locator(".filter-tag-all-scroll");
    const childRow = options.locator(".tag-path-row").filter({ has: window.getByText("城市/上海", { exact: true }) });
    await expect(childRow).toHaveCSS("padding-inline-start", "20px");
    await options.locator(".tag-path-toggle").filter({ hasText: "动效" }).click();
    await expect(options.getByText("动效/英超")).toHaveCount(0);
    await window.keyboard.press("Escape");
    await row("动效/篮球").click({ button: "right" });
    await menu.getByRole("menuitem", { name: /删除/ }).click();
    await expect(row("动效/篮球")).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await window.getByRole("button", { name: "标签管理", exact: true }).click();
    await expect(window.locator(".tag-management-grid")).toBeVisible();
    const management = window.getByTestId("tag-management-workspace");
    const child = management.getByText("城市/上海/夜景", { exact: true });
    await expect(child).toBeVisible();
    await management.locator('.tag-path-toggle[aria-label="城市"]').click();
    await expect(child).toHaveCount(0);
    await management.locator("input[type=search]").fill("夜景");
    await expect(child).toBeVisible();
    await management.locator("input[type=search]").clear();
    await expect(child).toHaveCount(0);
  });
});

test("drag tag branches in the sidebar and management, drop assets without moving files", async () => {
  await withTagLibrary(async ({ window, source, target, inspector }) => {
    const input = inspector.getByRole("combobox", { name: "添加标签" });
    await input.fill("城市/上海,城市/上海/夜景,参考");
    await input.press("Enter");
    await expect(inspector.locator(".inspector-tag-chip")).toHaveCount(3);
    const row = (name: string) => window.locator(`.nav-row[data-tag-path="${name}"]`);
    await expect(row("城市")).toBeVisible();
    const start = (await row("城市").boundingBox())!;
    const end = (await row("参考").boundingBox())!;
    await window.mouse.move(start.x + 30, start.y + start.height / 2);
    await window.mouse.down();
    await window.mouse.move(end.x + 32, end.y + end.height / 2, { steps: 8 });
    await window.mouse.move(end.x + 34, end.y + end.height / 2);
    await expect(row("参考")).toHaveClass(/is-tag-drop-target/);
    await window.mouse.up();
    await expect(row("参考/城市/上海/夜景")).toBeVisible();
    await expect(inspector.getByText("参考/城市/上海", { exact: true }).first()).toBeVisible();
    await target.dragTo(row("参考/城市/上海").locator("..").locator(".nav-disclosure"));
    await expect(row("参考/城市/上海").locator(".nav-count")).toHaveText("2");
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();
    await row("参考/城市").dragTo(window.locator(".nav-section").filter({ has: row("参考") }).locator(".nav-section-heading"));
    await expect(row("城市/上海/夜景")).toBeVisible();
    await row("城市").press("F2");
    const draft = window.getByRole("textbox", { name: "新标签名称" });
    await draft.fill("地区");
    await draft.press("Enter");
    await expect(row("地区/上海/夜景")).toBeVisible();
    await row("地区").click();
    await row("地区/上海").dragTo(row("参考"));
    await expect(row("地区")).toHaveCount(0);
    await expect(row("参考/上海/夜景")).toBeVisible();
    await expect(window.getByRole("navigation", { name: "当前浏览范围" })).toHaveText("所有资产");
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();
    await expect(window.getByRole("button", { name: /标签 · .*地区/ })).toHaveCount(0);
    await window.getByRole("button", { name: "标签管理", exact: true }).click();
    const grid = window.locator(".tag-management-grid");
    const item = (name: string) => grid.locator(`[data-tag-path="${name}"]`);
    await item("参考/上海/夜景").dragTo(item("参考"));
    await expect(item("参考/夜景")).toBeVisible();
    await expect(item("参考/上海").locator(".tag-management-chip-count")).toHaveText("2");
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await row("参考/上海").click({ modifiers: [modifier] });
    await row("参考/夜景").click({ modifiers: [modifier] });
    await expect(window.locator(".nav-row[data-tag-path].is-multi-selected")).toHaveCount(2);
    await row("参考/上海").dragTo(window.locator(".nav-section").filter({ has: row("参考") }).locator(".nav-section-heading"));
    await expect(row("上海")).toBeVisible();
    await expect(row("夜景")).toBeVisible();
  });
});
