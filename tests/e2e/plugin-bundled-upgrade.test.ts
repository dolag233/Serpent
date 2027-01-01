import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import AdmZip from 'adm-zip';

import {
  bundledPluginsManifestSchema,
  bundledPluginsSeedStateSchema,
  seedBundledPlugins,
} from '../../src/main/bundled-plugins';
import { loadOrCreatePluginDeviceId } from '../../src/main/plugin-device-identity';
import { GLOBAL_RUNTIME_SCOPE, PluginPackageManager } from '../../src/main/plugin-package-manager';
import { PLUGIN_API_VERSION } from '../../src/plugins/plugin-manifest';
import { removePathWithSyncRetry } from '../../src/worker/windows-fs-retry';
import {
  electronLaunchEnv,
  openAppSettingsDialog,
  openPluginSettingsTab,
  resolveElectronExecutablePath,
  waitForLibraryLoadingToFinish,
} from './electron-test-helpers';

test('upgrades a bundled plugin on startup and keeps its verified package across a full restart', async () => {
  test.setTimeout(120_000);
  const bundles = path.resolve('resources', 'bundled-plugins');
  const { plugins } = bundledPluginsManifestSchema.parse(
    JSON.parse(readFileSync(path.join(bundles, 'manifest.json'), 'utf8')),
  );
  const renamer = plugins.find(entry => entry.pluginId === 'com.dolag.serpent.renamer');
  if (!renamer) throw new Error('Missing bundled Renamer');
  const space = statfsSync(tmpdir());
  if (space.bavail * space.bsize < 512 * 1024 ** 2) throw new Error('Insufficient space for plugin test');
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-bundled-upgrade-'));
  const userDataDirectory = path.join(root, 'profile');
  const stateFilePath = path.join(userDataDirectory, 'plugins', 'bundled-plugins-seeded.json');
  const state = () => bundledPluginsSeedStateSchema.parse(JSON.parse(readFileSync(stateFilePath, 'utf8')));
  let app: ElectronApplication | undefined;
  try {
    // Keep the checked-in distribution intact. Only the isolated older fixture changes version.
    const version = '0.0.1';
    const bundledDirectory = path.join(root, 'previous');
    mkdirSync(bundledDirectory);
    const archive = new AdmZip(path.join(bundles, renamer.assetFileName));
    const manifest = JSON.parse(archive.readAsText('serpent-plugin.json'));
    archive.updateFile('serpent-plugin.json', Buffer.from(JSON.stringify({ ...manifest, version })));
    const bytes = archive.toBuffer();
    const previous = {
      ...renamer, version, releaseTag: 'v' + version,
      assetFileName: renamer.assetFileName.replace(renamer.version, version),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    writeFileSync(path.join(bundledDirectory, previous.assetFileName), bytes);
    writeFileSync(path.join(bundledDirectory, 'manifest.json'), JSON.stringify({ version: 1, plugins: [previous] }));
    const manager = new PluginPackageManager({
      userDataDirectory,
      deviceId: await loadOrCreatePluginDeviceId(userDataDirectory),
      serpentVersion: JSON.parse(readFileSync('package.json', 'utf8')).version,
      pluginApiVersion: PLUGIN_API_VERSION,
      platform: process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : 'win32',
      arch: process.arch === 'arm64' ? 'arm64' : 'x64',
      nodeAbi: Number(process.versions.modules),
    });
    const resolve = (pluginId: string) => manager.resolve({
      libraryId: GLOBAL_RUNTIME_SCOPE, libraryDirectory: userDataDirectory, pluginId,
    });
    const seeded = await seedBundledPlugins({ bundledDirectory, stateFilePath, manager });
    expect(seeded.installed).toEqual([renamer.pluginId]);
    expect(await resolve(renamer.pluginId)).toMatchObject({
      status: 'resolved', package: { lock: { version } },
    });
    const oldHash = state().seeded[renamer.pluginId]?.packageHash;
    expect(oldHash).toBeDefined();
    const cwd = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
    const launch = () => electron.launch({
      args: [cwd], cwd, executablePath: resolveElectronExecutablePath(),
      env: electronLaunchEnv({
        SERPENT_E2E: '1', SERPENT_E2E_HIDE_WINDOW: '1',
        SERPENT_E2E_USER_DATA_PATH: userDataDirectory,
        SERPENT_E2E_SEED_BUNDLED_PLUGINS: '1',
        SERPENT_E2E_CREATE_PARENT_PATH: root, SERPENT_E2E_RESTORE_RECENT: '1',
      }),
    });
    const checkSettings = async (instance: ElectronApplication, create: boolean) => {
      const page = await instance.firstWindow();
      if (create) {
        await page.getByRole('button', { name: '创建资源库', exact: true }).click();
        await page.getByRole('textbox', { name: '名称', exact: true }).fill('Bundle Test');
        await page.getByRole('button', { name: '创建', exact: true }).click();
      }
      await expect(page.getByRole('heading', { name: '导入资产以开始整理' })).toBeVisible();
      await waitForLibraryLoadingToFinish(page);
      const settings = await openAppSettingsDialog(instance, page);
      await openPluginSettingsTab(settings);
      const row = settings.locator('.plugin-settings-package-header').filter({ hasText: '批量重命名' });
      await expect(row.locator('.plugin-settings-package-version-inline')).toHaveText('v' + renamer.version);
      await expect(row.getByRole('checkbox', { name: '启用插件' })).toBeChecked();
    };
    app = await launch();
    await checkSettings(app, true);
    await app.close();
    app = undefined;
    const upgraded = state();
    expect(upgraded.seeded[renamer.pluginId]?.version).toBe(renamer.version);
    expect(upgraded.seeded[renamer.pluginId]?.packageHash).not.toBe(oldHash);
    app = await launch();
    await checkSettings(app, false);
    await app.close();
    app = undefined;
    expect(state()).toEqual(upgraded);
    const installed = await manager.listInstalled({ scope: 'user', integrity: 'verify' });
    for (const { pluginId, version } of plugins) {
      const packageHash = upgraded.seeded[pluginId]?.packageHash;
      expect(packageHash).toBeDefined();
      const lock = { pluginId, version, packageHash };
      expect(installed).toContainEqual(expect.objectContaining({
        status: 'valid', package: expect.objectContaining({ lock: expect.objectContaining(lock) }),
      }));
      expect(await resolve(pluginId)).toMatchObject({ status: 'resolved', package: { lock } });
    }
  } finally {
    await app?.close();
    removePathWithSyncRetry(root, { retryLimit: 20, retryDelayMs: 200 });
  }
});
