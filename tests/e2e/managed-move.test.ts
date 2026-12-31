import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';
import sharp from 'sharp';

import type { SerpentLibraryApi } from '../../src/shared/library-api';
import { assetCard, chooseStandardOption, openLinkedFolderImportMenu, resolveElectronExecutablePath } from './electron-test-helpers';

test('moves a managed asset to a real folder and exposes one visible undo', async () => {
  test.setTimeout(120_000);
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'serpent-managed-move-e2e-'));
  const sourcePath = path.join(temporaryRoot, 'move-me.png');
  const libraryName = '托管移动验收';
  const libraryPath = path.join(temporaryRoot, libraryName);
  const linkedRoot = path.join(temporaryRoot, 'External');
  mkdirSync(linkedRoot);
  await sharp({ create: { width: 80, height: 60, channels: 3, background: 'teal' } }).png().toFile(sourcePath);
  await sharp({ create: { width: 60, height: 80, channels: 3, background: 'navy' } }).png().toFile(path.join(linkedRoot, 'existing.png'));

  const applicationDirectory = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
  const application = await electron.launch({
    args: [applicationDirectory],
    cwd: applicationDirectory,
    executablePath: resolveElectronExecutablePath(),
    env: {
      ...process.env,
      SERPENT_E2E: '1',
      SERPENT_E2E_HIDE_WINDOW: '1',
      SERPENT_E2E_LINKED_SOURCE: linkedRoot,
      SERPENT_E2E_USER_DATA_PATH: path.join(temporaryRoot, 'user-data'),
      SERPENT_E2E_CREATE_PARENT_PATH: temporaryRoot,
      SERPENT_E2E_IMPORT_FILES: sourcePath,
    },
  });

  try {
    const window = await application.firstWindow();
    await window.getByRole('button', { name: '创建资源库' }).click();
    await window.getByRole('textbox', { name: '名称' }).fill(libraryName);
    await window.getByRole('button', { name: '创建', exact: true }).click();
    await window.getByRole('button', { name: '添加文件夹' }).click();
    await window.getByLabel('新文件夹名称').fill('Target');
    await window.keyboard.press('Enter');
    // 创建后自动进入新文件夹——回根再导入，让资产落在 Assets 根（测试
    // 断言 move-me.png 在根目录），且 Target 的计数保持 0。
    await window.getByRole('button', { name: '所有资产', exact: true }).click();
    await window.getByRole('button', { name: '导入文件', exact: true }).first().click();

    const asset = assetCard(window, 'move-me.png');
    await expect(asset).toBeVisible();
    await asset.click({ button: 'right' });
    await window.getByRole('menuitem', { name: '移动到文件夹…' }).click();
    await chooseStandardOption(window.getByLabel('目标文件夹'), { label: 'Target (0)' });
    const targetBadge = window.getByRole('button', { name: 'Target', exact: true }).locator('.nav-count');
    const rootBadge = window.getByRole('button', { name: '资源库根目录', exact: true }).locator('.nav-count');
    await expect(targetBadge).toHaveText('0');
    await expect(rootBadge).toHaveText('1');
    // Measure from the committed event, not from the click (disk time varies).
    const countProbe = await targetBadge.evaluateHandle(badge => {
      const api = (globalThis as typeof globalThis & { serpent: { library: SerpentLibraryApi } }).serpent.library;
      const started: number[] = [];
      const elapsed: number[] = [];
      const read = () => {
        const start = started[elapsed.length];
        if (start === undefined || badge.textContent !== (elapsed.length ? '0' : '1')) return;
        elapsed.push(performance.now() - start);
      };
      const observer = new MutationObserver(read);
      observer.observe(badge, { childList: true, characterData: true, subtree: true });
      const unsubscribe = api.onAssetsChanged(event => {
        if (!event.folderCountDeltas?.length) return;
        started.push(performance.now());
        read();
      });
      return {
        finish() {
          observer.disconnect();
          unsubscribe();
          return elapsed;
        },
      };
    });
    await window.getByRole('button', { name: '确认移动' }).click();
    await expect(window.locator('.workspace-notice')).toContainText('已移动 1 项资产');
    await expect(targetBadge).toHaveText('1');
    await expect(rootBadge).toHaveText('0');
    // The import notice can still be visible alongside the move notice.
    const undoMove = window.locator('.workspace-notice-item')
      .filter({ hasText: '已移动 1 项资产' })
      .getByRole('button', { name: '撤销' });
    await expect(undoMove).toBeVisible();
    expect(existsSync(path.join(libraryPath, 'Assets', 'Target', 'move-me.png'))).toBe(true);
    expect(existsSync(path.join(libraryPath, 'Assets', 'move-me.png'))).toBe(false);

    await undoMove.click();
    await expect(window.locator('.workspace-notice')).toContainText('已撤回上一步操作（1 项）。');
    await expect(targetBadge).toHaveText('0');
    await expect(rootBadge).toHaveText('1');
    const elapsed = await countProbe.evaluate(probe => probe.finish());
    await countProbe.dispose();
    expect(elapsed).toHaveLength(2);
    console.info('Committed move and undo to sidebar count (ms)', elapsed);
    await expect(assetCard(window, 'move-me.png')).toBeVisible();
    expect(existsSync(path.join(libraryPath, 'Assets', 'move-me.png'))).toBe(true);
    expect(existsSync(path.join(libraryPath, 'Assets', 'Target', 'move-me.png'))).toBe(false);

    // A cut between locations changes the asset ID. Exercise both directions
    // through the preload API and verify that the live sidebar follows it.
    const sourceId = await asset.getAttribute('data-asset-id');
    if (!sourceId) throw new Error('Missing source asset.');
    await openLinkedFolderImportMenu(application, window);
    const external = window.getByRole('button', { name: 'External', exact: true });
    const linkedBadge = external.locator('.nav-count');
    await expect(linkedBadge).toHaveText('1');
    const linkedId = await external.getAttribute('data-nav-folder-id');
    if (!linkedId) throw new Error('Missing linked folder.');
    const transfer = (id: string, target: string | null) => window.evaluate(async ({ id, target }) => {
      const api = (globalThis as typeof globalThis & { serpent: { library: SerpentLibraryApi } }).serpent.library;
      const open = await api.listOpen();
      if (!open.ok || !open.value[0]) throw new Error('Missing library.');
      const libraryId = open.value[0].libraryId;
      const updates: unknown[] = [];
      const unsubscribe = api.onAssetsChanged(event => {
        if (event.folderCountDeltas) updates.push(event.folderCountDeltas);
      });
      try {
        const result = await api.moveAssets({ libraryId, assetIds: [id], targetFolderId: target });
        if (!result.ok || !result.value.assets[0]) throw new Error('Move did not commit.');
        return { newId: result.value.assets[0].assetId, updates };
      } finally {
        unsubscribe();
      }
    }, { id, target });
    const out = await transfer(sourceId, linkedId);
    expect(out.updates).toEqual([[{ folderId: null, delta: -1 }, { folderId: linkedId, delta: 1 }]]);
    await expect(linkedBadge).toHaveText('2');
    await expect(rootBadge).toHaveText('0');
    expect(existsSync(path.join(linkedRoot, 'move-me.png'))).toBe(true);
    const back = await transfer(out.newId, null);
    expect(back.updates).toEqual([[{ folderId: linkedId, delta: -1 }, { folderId: null, delta: 1 }]]);
    await expect(linkedBadge).toHaveText('1');
    await expect(rootBadge).toHaveText('1');
    await window.getByRole('button', { name: '资源库根目录', exact: true }).click();
    await expect.poll(() => asset.locator('img').first().evaluate((image: HTMLImageElement) =>
      image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
    )).toBe(true);
    expect(existsSync(path.join(linkedRoot, 'move-me.png'))).toBe(false);
    expect(existsSync(path.join(libraryPath, 'Assets', 'move-me.png'))).toBe(true);
  } finally {
    await application.close();
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});
