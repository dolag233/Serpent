import { cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, statfsSync, rmSync, writeFileSync } from 'node:fs';
import type { SerpentLibraryApi } from '../../src/shared/library-api';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { chooseStandardOption, electronLaunchEnv, openAppSettingsDialog, openPluginAdvancedInstallDialog, openPluginSettingsTab, resolveElectronExecutablePath, waitForLibraryLoadingToFinish } from './electron-test-helpers';

// The official plugin is maintained in its own repository. Supply an unpacked
// package explicitly; never install into the developer's real userData/library.
test('renamer retains input across tabs and applies the complete selection with progress', async () => {
  test.setTimeout(180_000);
  const source = process.env.SERPENT_E2E_RENAMER_PACKAGE;
  test.skip(!source, 'Set SERPENT_E2E_RENAMER_PACKAGE to an unpacked official Renamer package.');
  const count = Number(process.env.SERPENT_E2E_RENAMER_COUNT ?? 150);
  expect(Number.isInteger(count) && count > 1 && count <= 10_000).toBe(true);
  const disk = statfsSync(tmpdir());
  if (disk.bavail * disk.bsize < 1024 ** 3) throw new Error('Insufficient space for rename fixture.');
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'serpent-renamer-interaction-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const packageDirectory = path.join(temporaryRoot, 'package');
    for (const entry of ['serpent-plugin.json', 'README.md', 'LICENSE', 'entry', 'src']) {
      cpSync(path.join(source!, entry), path.join(packageDirectory, entry), { recursive: true });
    }
    const sourceRoot = path.join(temporaryRoot, 'Samples');
    mkdirSync(sourceRoot);
    for (let index = 0; index < count; index++) {
      writeFileSync(path.join(sourceRoot, `sample-${index}.txt`), `Unique test asset ${index}`);
    }
    const appDirectory = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
    app = await electron.launch({
      args: [appDirectory], cwd: appDirectory, executablePath: resolveElectronExecutablePath(),
      env: electronLaunchEnv({ SERPENT_E2E: '1',
        SERPENT_E2E_HIDE_WINDOW: '1',
        SERPENT_E2E_USER_DATA_PATH: path.join(temporaryRoot, 'user-data'),
        SERPENT_E2E_CREATE_PARENT_PATH: temporaryRoot,
        SERPENT_E2E_AUTOMATION_CONFIRM: '1',
        SERPENT_E2E_PLUGIN_PACKAGE: packageDirectory,
      }),
    });
    const page = await app.firstWindow();
    page.on('console', (message) => {
      if (message.text().includes('PLUGIN_COMMAND_TIMEOUT')) console.info('Renamer command timed out');
    });
    await page.getByRole('button', { name: '创建资源库', exact: true }).click();
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('Renamer Test');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.getByRole('heading', { name: '导入资产以开始整理' })).toBeVisible();
    await waitForLibraryLoadingToFinish(page);
    const settings = await openAppSettingsDialog(app, page);
    await openPluginSettingsTab(settings);
    const install = await openPluginAdvancedInstallDialog(page, settings);
    await chooseStandardOption(install.getByLabel('安装范围'), 'library');
    await install.getByRole('button', { name: '安装文件夹' }).click();
    await expect(settings.getByRole('checkbox', { name: '启用插件' })).toBeEnabled({ timeout: 30_000 });
    await settings.locator('label.plugin-settings-enable-toggle').click();
    const consent = page.locator('#local-confirmation-dialog');
    await expect(consent).toContainText('非受限模式');
    await consent.locator('.ui-button--primary').click();
    await expect(settings.getByRole('checkbox', { name: '启用插件' })).toBeChecked();
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    const destination = path.join(temporaryRoot, 'Renamer Test', 'Assets', 'Samples');
    renameSync(sourceRoot, destination);
    await page.getByRole('button', { name: '刷新磁盘变化' }).click();
    await page.getByRole('button', { name: '所有资产', exact: true }).click();
    await expect(page.locator('.item-count')).toContainText(String(count), { timeout: 30_000 });
    await page.locator('.asset-card').first().click();
    await page.keyboard.press('ControlOrMeta+A');
    await expect(page.locator('.asset-card.is-selected').nth(1)).toBeVisible({ timeout: 15_000 });
    await page.locator('.asset-card').first().click({ button: 'right' });
    await expect(page.locator('.context-menu-selection-summary')).toContainText(String(count));
    await page.getByRole('menuitem', { name: '批量重命名', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '批量重命名', exact: true });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText(`已选 ${count} 个资产`);
    console.info('initial focus', await page.evaluate(() => ({
      focused: document.hasFocus(), active: document.activeElement?.tagName,
    })));
    await dialog.getByLabel('添加前缀', { exact: true }).click();
    await page.keyboard.type('test-');
    await expect(dialog.getByLabel('添加前缀', { exact: true })).toHaveValue('test-');
    for (let index = 0; index < 3; index += 1) {
      const started = Date.now();
      await dialog.getByRole('tab', { name: '自动编号', exact: true }).click();
      const toggle = dialog.getByRole('switch', { name: '自动编号', exact: true });
      if (index === 0) await toggle.click();
      await expect(toggle).toBeChecked();
      await dialog.getByLabel('编号格式', { exact: true }).click();
      await page.getByRole('option', { name: '0001、0002、0003', exact: true }).click();
      await expect(toggle).toBeChecked();
      await expect(dialog.getByLabel('固定位数', { exact: true })).toBeVisible();
      console.info('parameter round-trip ms', Date.now() - started);
      await dialog.getByRole('tab', { name: '前缀和后缀', exact: true }).click();
      await expect(dialog.getByLabel('添加前缀', { exact: true })).toHaveValue('test-');
    }
    await dialog.getByRole('tab', { name: '自动编号', exact: true }).click();
    const sort = dialog.getByLabel('排序方式', { exact: true });
    await expect(sort).toContainText('当前浏览顺序');
    await sort.click();
    await page.getByRole('option', { name: '名称', exact: true }).click();
    await expect(sort).toContainText('名称');
    await dialog.getByLabel('排序方向', { exact: true }).click();
    await page.getByRole('option', { name: '降序', exact: true }).click();
    await expect(dialog.locator('.plugin-widget-list__row').first()).toContainText(`sample-${count - 1}.txt`);
    await dialog.getByLabel('排序方向', { exact: true }).click();
    await page.getByRole('option', { name: '升序', exact: true }).click();
    await expect(dialog.locator('.plugin-widget-list__row').first()).toContainText('sample-0.txt');
    await expect(dialog).toContainText(`将重命名 ${count} 个`);
    // Quick operations finish before the delayed overlay opens. Record the
    // protocol in every run and sample the visible bar when it is present.
    const readProgress = await page.evaluateHandle(() => {
      const { library } = (globalThis as typeof globalThis & {
        serpent: { library: SerpentLibraryApi };
      }).serpent;
      const state = { prepared: 0, advanced: 0, completed: 0, barMax: 0, barValue: 0 };
      const unsubscribe = library.onProgress(event => {
        if (event.type !== 'asset.fileOperation.progress' || event.kind !== 'rename') return;
        if (event.phase === 'prepare') state.prepared = event.totalFiles;
        if (event.phase === 'run') state.advanced = event.filesProcessed;
        if (event.phase === 'complete') state.completed = event.filesProcessed;
        const bar = document.querySelector('.blocking-progress-dialog [role="progressbar"][aria-valuenow]');
        if (bar) {
          state.barMax = Number(bar.getAttribute('aria-valuemax'));
          state.barValue = Number(bar.getAttribute('aria-valuenow'));
        }
      });
      return () => { unsubscribe(); return state; };
    });
    const started = Date.now();
    await dialog.getByRole('button', { name: '应用', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(`${count} 个资产已重命名。`, { exact: true })).toBeVisible({ timeout: 60_000 });
    const elapsedMs = Date.now() - started;
    const progress = await readProgress.evaluate(read => read());
    expect(progress.prepared).toBe(count);
    expect(progress.advanced).toBeGreaterThan(0);
    expect(progress.completed).toBe(count);
    if (progress.barValue > 0) expect(progress.barMax).toBe(count);
    await expect(page.getByRole('dialog', { name: '正在重命名文件' })).toBeHidden();
    const files = readdirSync(destination);
    expect(files).toHaveLength(count);
    expect(files.every(file => /^test-sample-\d+_\d+\.txt$/u.test(file))).toBe(true);
    const names = new Set(files);
    for (let index = 0; index < count; index++) {
      expect(names.has(`test-sample-${index}_${String(index + 1).padStart(3, '0')}.txt`)).toBe(true);
    }
    console.info('rename through official plugin', { count, elapsedMs, progress });
  } finally {
    try {
      await app?.close();
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});
