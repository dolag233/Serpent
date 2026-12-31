import { cpSync, mkdtempSync, readdirSync, statfsSync, rmSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { heifFixture } from '../heif-fixture';
import type { SerpentLibraryApi } from '../../src/shared/library-api';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { chooseStandardOption, electronLaunchEnv, importFilesThroughBridge, openAppSettingsDialog, openPluginAdvancedInstallDialog, openPluginSettingsTab, resolveElectronExecutablePath, waitForLibraryLoadingToFinish } from './electron-test-helpers';

// The official plugin is maintained in its own repository. Supply an unpacked
// package explicitly; never install into the developer's real userData/library.
test('auto naming applies a folder rule to imported assets', () => checkNaming(false));
test('auto naming applies global defaults to root documents and images', () => checkNaming(true));

test('manual root menu rule applies to mixed imports from all assets and continues after restart', () => checkNaming(false, true));

async function checkNaming(automatic: boolean, manualRoot = false) {
  test.setTimeout(180_000);
  const source = process.env.SERPENT_E2E_AUTO_NAMING_PACKAGE;
  test.skip(!source, 'Set SERPENT_E2E_AUTO_NAMING_PACKAGE to an unpacked official Naming package.');
  const disk = statfsSync(tmpdir());
  if (disk.bavail * disk.bsize < 1024 ** 3) throw new Error('Insufficient space for rename fixture.');
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'serpent-auto-naming-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const packageDirectory = path.join(temporaryRoot, 'package');
    for (const entry of ['serpent-plugin.json', 'README.md', 'LICENSE', 'entry']) {
      cpSync(path.join(source!, entry), path.join(packageDirectory, entry), { recursive: true });
    }
    const files = (manualRoot ? ['1.gif', '2.pdf', '3.jpg', '4.jpg', '5.jpg'] : ['1.heic', '10.md', '2.log']).map(name => path.join(temporaryRoot, name));
    if (manualRoot) {
      for (const [index, file] of files.entries()) {
        if (file.endsWith('.pdf')) continue;
        await sharp({ create: { width: 128, height: 96, channels: 3,
          background: { r: index * 44, g: 120, b: 200 } } }).toFile(file);
      }
    } else files.forEach((file, index) => writeFileSync(file, index ? String(index) : heifFixture));
    const appDirectory = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
    const launch = (imports: string[]) => electron.launch({
      args: [appDirectory], cwd: appDirectory, executablePath: resolveElectronExecutablePath(),
      env: electronLaunchEnv({ SERPENT_E2E: '1',
        SERPENT_E2E_HIDE_WINDOW: '1',
        SERPENT_E2E_RESTORE_RECENT: '1',
        SERPENT_E2E_USER_DATA_PATH: path.join(temporaryRoot, 'user-data'),
        SERPENT_E2E_CREATE_PARENT_PATH: temporaryRoot,
        SERPENT_E2E_AUTOMATION_CONFIRM: '1',
        SERPENT_E2E_IMPORT_FILES: imports.join(path.delimiter),
        SERPENT_E2E_PLUGIN_PACKAGE: packageDirectory,
      }),
    });
    app = await launch(files);
    let page = await app.firstWindow();
    page.on('console', (message) => {
      if (message.text().includes('PLUGIN_COMMAND_TIMEOUT')) console.info('Naming command timed out');
    });
    await page.getByRole('button', { name: '创建资源库', exact: true }).click();
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('Naming Test');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.getByRole('heading', { name: '导入资产以开始整理' })).toBeVisible();
    await waitForLibraryLoadingToFinish(page);
    const settings = await openAppSettingsDialog(app, page);
    await openPluginSettingsTab(settings);
    const install = await openPluginAdvancedInstallDialog(page, settings);
    await chooseStandardOption(install.getByLabel('安装范围'), automatic || manualRoot ? 'user' : 'library');
    await install.getByRole('button', { name: '安装文件夹' }).click();
    await expect(settings.getByRole('checkbox', { name: '启用插件' })).toBeEnabled({ timeout: 30_000 });
    if (automatic) {
      // The inactive plugin has no editor command. Only ordinary settings
      // should be visible, never its unfiltered rule fields.
      await settings.getByRole('button', { name: '打开插件设置', exact: true }).click();
      await expect(settings.getByLabel('启用方式', { exact: true })).toContainText('逐文件夹手动启用');
      await expect(settings.getByLabel('默认命名格式', { exact: true })).toHaveCount(0);
      await openPluginSettingsTab(settings);
    }
    await settings.locator('label.plugin-settings-enable-toggle').click();
    if (!automatic && !manualRoot) {
      // Library-scoped packages require a separate device trust decision.
      const consent = page.locator('#local-confirmation-dialog');
      await expect(consent).toContainText('非受限模式');
      await consent.locator('.ui-button--primary').click();
    }
    await expect(settings.getByRole('checkbox', { name: '启用插件' })).toBeChecked();
    await settings.getByRole('button', { name: '打开插件设置', exact: true }).click();
    const mode = settings.getByLabel('启用方式', { exact: true });
    await expect(mode).toContainText('逐文件夹手动启用');
    await expect(settings.getByText('自动命名新加入的文件', { exact: true })).toHaveCount(0);
    const pattern = settings.getByLabel('默认命名格式', { exact: true });
    await expect(pattern).toHaveCount(0);
    await expect(settings.getByText('命名预览', { exact: true })).toHaveCount(0);
    if (automatic) {
      await settings.screenshot({ path: test.info().outputPath('manual.png') });
      await chooseStandardOption(mode, 'automatic');
      await expect(mode).toContainText('所有文件夹自动启用');
      await settings.getByRole('button', { name: '移除编号' }).click();
      await pattern.fill('*');
      await expect(settings).toContainText('文件名不能包含 *');
      await expect(settings.locator('.plugin-pattern-chip')).toHaveCount(0);
      await pattern.fill('');
      await pattern.pressSequentially('Note_');
      const insert = settings.getByLabel('插入变量', { exact: true });
      await chooseStandardOption(insert, '%NNN');
      await expect(pattern).toHaveValue('Note_');
      await expect(settings.locator('.plugin-pattern-chip')).toHaveText(['编号']);
      const start = settings.getByLabel('开始序号', { exact: true });
      await start.fill('7');
      await expect(start).toHaveValue('7');
      await expect(settings).toContainText('Note_007.md');
      await chooseStandardOption(insert, '*');
      await expect(settings).toContainText('Note_007Notes.md');
      await expect(settings.getByText(/在原名中查找|替换为|使用正则表达式/)).toHaveCount(0);
      await settings.getByRole('button', { name: '移除原名' }).click();
      await expect(settings).toContainText('Note_007.md');
      await chooseStandardOption(mode, 'manual');
      await expect(pattern).toHaveCount(0);
      await expect(insert).toHaveCount(0);
      await expect(start).toHaveCount(0);
      await expect(settings.getByText('命名预览', { exact: true })).toHaveCount(0);
      await chooseStandardOption(mode, 'automatic');
      await expect(pattern).toHaveValue('Note_');
      await expect(settings.locator('.plugin-pattern-chip')).toHaveText(['编号']);
      await expect(settings).toContainText('Note_007.md');
      await expect(mode).toBeEnabled();
      await settings.getByRole('button', { name: '关闭', exact: true }).click();
      const reopened = await openAppSettingsDialog(app, page);
      await openPluginSettingsTab(reopened);
      await reopened.getByRole('button', { name: '打开插件设置', exact: true }).click();
      await expect(pattern).toHaveValue('Note_');
      await expect(settings.locator('.plugin-pattern-chip')).toHaveText(['编号']);
      await expect(start).toHaveValue('7');
      await expect(settings).toContainText('Note_007.md');
      const screenshot = test.info().outputPath('auto-naming-settings.png');
      await settings.screenshot({ path: screenshot });
      await test.info().attach('auto-naming-settings', { path: screenshot, contentType: 'image/png' });
    }
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    page.setDefaultTimeout(12000);
    const dialog = page.getByRole('dialog', { name: '设置自动命名', exact: true });
    const toggle = dialog.getByLabel('在此文件夹中自动命名', { exact: true });
    const openRootRule = async () => {
      await page.getByRole('button', { name: '资源库根目录' }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '设置自动命名', exact: true }).click();
      await expect(dialog).toBeVisible();
    };
    if (manualRoot) {
      const pdfBytes = await app.evaluate(async ({ BrowserWindow }) => {
        const pdf = await BrowserWindow.getAllWindows().find(win => !win.isDestroyed())!.webContents.printToPDF({});
        return pdf.toString('base64');
      });
      writeFileSync(files[1]!, Buffer.from(pdfBytes, 'base64'));
      await openRootRule();
      await toggle.click();
      await expect(dialog.getByLabel('命名格式', { exact: true })).toHaveValue('File_');
      await expect(dialog.locator('.plugin-pattern-chip')).toHaveText(['编号']);
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: '所有资产', exact: true }).click();
      const root = path.join(temporaryRoot, 'Naming Test', 'Assets');
      const expected = ['File_0001.gif', 'File_0002.pdf', 'File_0003.jpg', 'File_0004.jpg', 'File_0005.jpg'];
      await page.getByRole('button', { name: '导入文件', exact: true }).first().click();
      await expect.poll(() => readdirSync(root).sort(), { timeout: 15000 }).toEqual(expected);
      for (const name of expected) await expect(page.locator('.asset-card', { hasText: name })).toBeVisible();
      // Consecutive JPGs trigger the normal sequence prompt. Keep individual files.
      await page.getByRole('button', { name: '保持为单独文件', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath('mixed.png') });
      await openRootRule();
      await expect(dialog.getByLabel('开始序号', { exact: true })).toHaveValue('6');
      await dialog.getByRole('button', { name: '取消' }).click();
      await app.close();
      const extra = path.join(temporaryRoot, 'extra.md');
      writeFileSync(extra, 'After restart');
      app = await launch([extra]);
      page = await app.firstWindow();
      await expect(page.locator('.asset-card', { hasText: expected[0] })).toBeVisible({ timeout: 15000 });
      await importFilesThroughBridge(page);
      await expect.poll(() => readdirSync(root).sort(), { timeout: 15000 }).toEqual([...expected, 'File_0006.md']);
      return;
    }
    if (automatic) {
      await page.evaluate(async () => {
        const api = (globalThis as typeof globalThis & { serpent: { library: SerpentLibraryApi } }).serpent.library;
        const libraries = await api.listOpen();
        if (!libraries.ok) throw new Error('Missing library');
        const imported = await api.importFiles({ libraryId: libraries.value[0]!.libraryId, detectImageSequences: false });
        if (!imported.ok) throw new Error(imported.error.message);
      });
      const root = path.join(temporaryRoot, 'Naming Test', 'Assets');
      await expect.poll(() => readdirSync(root).sort(), { timeout: 15000 })
        .toEqual(['Note_007.heic', 'Note_008.log', 'Note_009.md']);
    }
    const target = await page.evaluate(async () => {
      const api = (globalThis as typeof globalThis & { serpent: { library: SerpentLibraryApi } }).serpent.library;
      const libraries = await api.listOpen();
      if (!libraries.ok) throw new Error('Missing library');
      const libraryId = libraries.value[0]!.libraryId;
      const folder = await api.createFolder({ libraryId, name: 'Pages' });
      if (!folder.ok) throw new Error('Missing folder');
      return { libraryId, targetFolderId: folder.value.folderId };
    });
    await page.getByRole('button', { name: '资源库根目录' }).click();
    const folder = page.locator('.folder-card', { hasText: 'Pages' });
    const openFolderRule = async () => {
      await folder.click({ button: 'right' });
      const command = page.getByRole('menuitem', { name: '设置自动命名', exact: true });
      await expect(command).toBeVisible();
      await expect(page.getByRole('menuitem', { name: '移除命名规则', exact: true })).toHaveCount(0);
      await command.click();
      await expect(dialog).toBeVisible();
    };
    await openFolderRule();
    await dialog.screenshot({ path: test.info().outputPath('initial.png') });
    if (automatic) {
      await expect(toggle).toBeChecked();
      const rule = dialog.getByLabel('命名规则', { exact: true });
      await expect(rule).toContainText('使用默认规则');
      await expect(dialog).toContainText('Note_007.md');
      await chooseStandardOption(rule, 'custom');
      await expect(dialog.getByLabel('命名格式', { exact: true })).toHaveValue('Note_');
      await expect(dialog.locator('.plugin-pattern-chip')).toHaveText(['编号']);
      await toggle.click();
      await expect(rule).toHaveCount(0);
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toBeHidden();
      await openFolderRule();
      await expect(toggle).not.toBeChecked();
      await toggle.click();
      await expect(rule).toContainText('使用默认规则');
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toBeHidden();
      return;
    }
    await expect(toggle).not.toBeChecked();
    await expect(dialog.getByLabel('命名格式', { exact: true })).toHaveCount(0);
    await toggle.click();
    const chips = dialog.locator('.plugin-pattern-chip');
    await expect(chips).toHaveText(['编号']);
    await expect(dialog.getByText(/编辑公式|在原名中查找|替换为|使用正则表达式/)).toHaveCount(0);
    const literal = dialog.getByLabel('命名格式', { exact: true });
    const menu = dialog.getByLabel('插入变量', { exact: true });
    await dialog.getByRole('button', { name: '移除编号' }).click();
    await literal.fill('*');
    await expect(chips).toHaveCount(0);
    await expect(dialog).toContainText('文件名不能包含 *');
    await dialog.screenshot({ path: test.info().outputPath('literal-star.png') });
    await literal.fill('＊_%N_%T_{name}');
    await expect(dialog).toContainText('＊_%N_%T_{name}.md');
    await expect(chips).toHaveCount(0);
    await literal.fill('');
    await chooseStandardOption(menu, '*');
    await dialog.getByLabel('文字 · 原名', { exact: true }).fill('_');
    await chooseStandardOption(menu, '%D');
    await dialog.getByLabel('文字 · 日期', { exact: true }).fill('_');
    await chooseStandardOption(menu, '%NNN');
    await expect(chips).toHaveText(['原名', '日期', '编号']);
    await chips.first().dragTo(chips.nth(1));
    await expect(chips).toHaveText(['日期', '原名', '编号']);
    await expect(dialog).toContainText('_Notes_001.md');
    await dialog.screenshot({ path: test.info().outputPath('blocks.png') });
    const gap = dialog.getByLabel('文字 · 原名', { exact: true });
    await gap.fill('_插画_');
    await expect(dialog).toContainText('_Notes_插画_001.md');
    await gap.fill('_');
    await dialog.getByRole('button', { name: '移除日期' }).click();
    await dialog.getByRole('button', { name: '移除原名' }).click();
    await literal.fill('Page_');
    await expect(dialog).toContainText('Page_001.md');
    await dialog.screenshot({ path: test.info().outputPath('folder-active.png') });
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toBeHidden();
    await page.evaluate(async input => {
      const api = (globalThis as typeof globalThis & { serpent: { library: SerpentLibraryApi } }).serpent.library;
      const imported = await api.importFiles({ ...input, detectImageSequences: false });
      if (!imported.ok) throw new Error(imported.error.message);
    }, target);
    const destination = path.join(temporaryRoot, 'Naming Test', 'Assets', 'Pages');
    await expect.poll(() => readdirSync(destination).sort(), { timeout: 15000 })
      .toEqual(['Page_001.heic', 'Page_002.log', 'Page_003.md']);
    await openFolderRule();
    await expect(toggle).toBeChecked();
    const next = dialog.getByLabel('开始序号', { exact: true });
    await expect(next).toHaveValue('4');
    await toggle.click();
    await expect(dialog.getByLabel('命名格式', { exact: true })).toHaveCount(0);
    await dialog.screenshot({ path: test.info().outputPath('folder-paused.png') });
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toBeHidden();
    await openFolderRule();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(chips).toHaveText(['编号']);
    await expect(dialog.getByLabel('命名格式', { exact: true })).toHaveValue('Page_');
    await expect(next).toHaveValue('4');
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: '所有资产', exact: true }).click();
    await expect(page.locator('.asset-card')).toHaveCount(3);
    await expect(page.locator('.asset-card', { hasText: 'Page_001' })).toBeVisible();
    await page.getByRole('button', { name: '快速选择' }).click();
    await page.locator('[data-select-first] input').fill('2');
    await page.locator('[data-select-first] button').click();
    await expect(page.locator('.asset-card.is-selected')).toHaveCount(2);
    const card = page.locator('.asset-card', { hasText: 'Page_001' });
    await expect.poll(() => card.locator('img').evaluateAll(images =>
      images.some(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))).toBe(true);
    await card.dblclick();
    await expect.poll(() => page.locator('.preview-image-viewport img').evaluateAll(images =>
      images.some(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth === 812))).toBe(true);
  } finally {
    try {
      await app?.close();
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
