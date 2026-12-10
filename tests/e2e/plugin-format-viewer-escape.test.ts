import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import {
  chooseStandardOption,
  electronLaunchEnv,
  openAppSettingsDialog,
  openPluginAdvancedInstallDialog,
  openPluginSettingsTab,
  resolveElectronExecutablePath,
} from './electron-test-helpers';

test.describe.configure({ timeout: 180_000 });

const PLUGIN_ID = 'com.serpent.viewer-escape-probe';
const ASSET_NAME = 'escape-probe.escprobe';

function createFormatViewerPlugin(packageDirectory: string): void {
  mkdirSync(path.join(packageDirectory, 'entry', 'ui'), { recursive: true });
  writeFileSync(
    path.join(packageDirectory, 'serpent-plugin.json'),
    `${JSON.stringify({
      manifestVersion: 1,
      id: PLUGIN_ID,
      version: '1.0.0',
      name: 'Viewer Escape Probe',
      description: 'Temporary format-viewer fixture for Escape routing.',
      author: 'Serpent',
      license: 'MIT',
      engines: { serpent: '>=0.1.0 <1.0.0', pluginApi: 1 },
      runtime: { mode: 'restricted', entry: 'entry/main.js' },
      ui: { entry: 'entry/ui/index.html' },
      permissions: ['ui.viewer'],
      contributes: {
        commands: [],
        menus: {},
        toolbar: [],
        inspector: [],
        viewerActions: [],
        views: [{
          id: 'escape-viewer',
          title: 'Escape Probe Viewer',
          location: 'format-viewer',
          entry: 'entry/ui/viewer.html',
          extensions: ['.escprobe'],
        }],
        settings: [],
        hooks: [],
        jobs: [],
        providers: [],
      },
    }, null, 2)}\n`,
  );
  writeFileSync(
    path.join(packageDirectory, 'entry', 'main.js'),
    'export async function setup() {}\n',
  );
  writeFileSync(
    path.join(packageDirectory, 'entry', 'ui', 'index.html'),
    '<!doctype html><html><body>Viewer Escape Probe</body></html>\n',
  );
  writeFileSync(
    path.join(packageDirectory, 'entry', 'ui', 'viewer.html'),
    '<!doctype html><html lang="en"><meta charset="utf-8"><body><main id="escape-viewer-focus" tabindex="0"><h1 id="escape-viewer-marker">Plugin format viewer content</h1></main></body></html>\n',
  );
  writeFileSync(path.join(packageDirectory, 'README.md'), '# Viewer Escape Probe\n');
  writeFileSync(path.join(packageDirectory, 'LICENSE'), 'MIT\n');
}

test('Escape closes a plugin format viewer after focus enters its iframe', async () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'serpent-format-viewer-escape-e2e-'));
  const libraryName = '插件查看器Esc验收';
  const packageDirectory = path.join(temporaryRoot, 'viewer-escape-probe');
  const assetPath = path.join(temporaryRoot, ASSET_NAME);
  const userDataPath = path.join(temporaryRoot, 'user-data');
  createFormatViewerPlugin(packageDirectory);
  writeFileSync(assetPath, 'Temporary format-viewer fixture.\n');

  const executablePath = resolveElectronExecutablePath();
  const applicationDirectory = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
  let application: ElectronApplication | undefined;

  try {
    application = await electron.launch({
      args: [applicationDirectory],
      cwd: applicationDirectory,
      executablePath,
      env: electronLaunchEnv({
        SERPENT_E2E: '1',
        SERPENT_E2E_CREATE_PARENT_PATH: temporaryRoot,
        SERPENT_E2E_IMPORT_FILES: assetPath,
        SERPENT_E2E_PLUGIN_PACKAGE: packageDirectory,
        SERPENT_E2E_USER_DATA_PATH: userDataPath,
      }),
    });

    const window = await application.firstWindow();
    await window.getByRole('button', { name: '创建资源库' }).click();
    await window.getByRole('textbox', { name: '名称' }).fill(libraryName);
    await window.getByRole('button', { name: '创建', exact: true }).click();

    const settings = await openAppSettingsDialog(application, window);
    await openPluginSettingsTab(settings);
    await expect(settings.getByText('暂未安装插件。', { exact: true }).first()).toBeVisible();
    const installDialog = await openPluginAdvancedInstallDialog(window, settings);
    await chooseStandardOption(installDialog.getByLabel('安装范围'), 'user');
    await installDialog.getByRole('button', { name: '安装文件夹' }).click();
    await expect(settings.getByText(/Viewer Escape Probe\s*-\s*v1\.0\.0/)).toBeVisible({ timeout: 30_000 });

    await settings.locator('.app-settings-nav-plugin-settings-toggle').click();
    const pluginCard = settings.locator('.plugin-settings-scope-card').filter({
      hasText: '全局插件',
    }).locator('.plugin-settings-package').filter({ hasText: 'Viewer Escape Probe' });
    const enableToggle = pluginCard.getByRole('checkbox', { name: '启用插件' });
    await expect(enableToggle).not.toBeChecked();
    await pluginCard.locator('label.plugin-settings-enable-toggle').click();
    await expect(enableToggle).toBeChecked();
    await settings.getByRole('button', { name: '关闭' }).click();

    await window.getByRole('button', { name: '导入文件', exact: true }).first().click();
    const assetCard = window.locator(`.asset-card[data-asset-name="${ASSET_NAME}"]`);
    await expect(assetCard).toBeVisible({ timeout: 30_000 });
    await assetCard.dblclick();

    const viewerPanel = window.locator('.plugin-format-viewer-panel');
    await expect(viewerPanel).toBeVisible({ timeout: 30_000 });
    const frame = window.frameLocator('iframe.plugin-format-viewer-frame');
    await expect(frame.locator('#escape-viewer-marker')).toBeVisible({ timeout: 20_000 });

    const focusedContent = frame.locator('#escape-viewer-focus');
    await focusedContent.click();
    await expect(focusedContent).toBeFocused();
    await expect.poll(() => window.evaluate(() =>
      document.activeElement?.matches('iframe.plugin-format-viewer-frame') ?? false,
    )).toBe(true);

    await window.keyboard.press('Escape');
    await expect(viewerPanel).toBeHidden({ timeout: 10_000 });
    await expect(assetCard).toBeVisible();
  } finally {
    await application?.close().catch(() => undefined);
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
