import { mkdirSync, mkdtempSync, renameSync, statfsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { electronLaunchEnv, resolveElectronExecutablePath, waitForLibraryLoadingToFinish } from './electron-test-helpers';

test('quick selection and Shift include unloaded pages in browser order', async () => {
  test.setTimeout(150_000);
  const count = 10_000;
  const disk = statfsSync(tmpdir());
  if (disk.bavail * disk.bsize < 1024 ** 3) throw new Error('Insufficient space for browse fixture.');
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'serpent-browse-order-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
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
      }),
    });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '创建资源库', exact: true }).click();
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('Browse Test');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.getByRole('heading', { name: '导入资产以开始整理' })).toBeVisible();
    await waitForLibraryLoadingToFinish(page);
    const destination = path.join(temporaryRoot, 'Browse Test', 'Assets', 'Samples');
    renameSync(sourceRoot, destination);
    await page.getByRole('button', { name: '刷新磁盘变化' }).click();
    await page.getByRole('button', { name: '所有资产', exact: true }).click();
    await expect(page.locator('.item-count')).toContainText(String(count), { timeout: 30_000 });
    const first = page.locator('.asset-card', { hasText: 'sample-0.txt' });
    const canvas = page.locator('.workspace-canvas');
    await first.click();
    await canvas.evaluate(el => el.scrollTo(0, el.scrollHeight));
    const last = page.locator('.asset-card', { hasText: 'sample-9999.txt' });
    await last.click({ modifiers: ['Shift'], timeout: 30_000 });
    await expect(last).toHaveClass(/is-selected/);
    await last.click({ button: 'right' });
    await expect(page.locator('.context-menu-selection-summary')).toContainText('10000');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '快速选择' }).click();
    await page.locator('[data-select-first] input').fill('2000');
    await page.locator('[data-select-first] button').click();
    await canvas.evaluate(el => el.scrollTo(0, 0));
    await expect(first).toHaveClass(/is-selected/);
    await first.click({ button: 'right' });
    await expect(page.locator('.context-menu-selection-summary')).toContainText('2000');
    await page.keyboard.press('Escape');
    // Page geometry can settle after the first scroll. Re-center using the
    // mounted file numbers, not an assumption of equal row heights.
    await expect.poll(async () => canvas.evaluate(el => {
      const indexes = [...el.querySelectorAll('.asset-card')].flatMap(card => {
        const match = /sample-(\d+)\.txt/.exec(card.textContent ?? '');
        return match ? [Number(match[1])] : [];
      });
      if (indexes.includes(1999) && indexes.includes(2000)) return true;
      const center = indexes.length ? (Math.min(...indexes) + Math.max(...indexes)) / 2 : null;
      el.scrollTo(0, center === null || Math.abs(center - 2000) > 500
        ? el.scrollHeight * 0.2 : el.scrollTop + (2000 - center) * el.scrollHeight / 10000);
      return false;
    }), { timeout: 30_000 }).toBe(true);
    const boundary = page.locator('.asset-card', { hasText: 'sample-1999.txt' });
    const next = page.locator('.asset-card', { hasText: 'sample-2000.txt' });
    await expect(boundary).toHaveClass(/is-selected/);
    await expect(next).not.toHaveClass(/is-selected/);

    // Quick selection anchors the range at the first asset, even off-screen.
    await next.click({ modifiers: ['Shift'] });
    await expect(next).toHaveClass(/is-selected/);
    await expect(boundary).toHaveClass(/is-selected/);
    await next.click({ button: 'right' });
    await expect(page.locator('.context-menu-selection-summary')).toContainText('2001');
    await page.keyboard.press('Escape');
    await canvas.evaluate(el => el.scrollTo(0, 0));
    await expect(first).toHaveClass(/is-selected/);
  } finally {
    try {
      await app?.close();
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});
