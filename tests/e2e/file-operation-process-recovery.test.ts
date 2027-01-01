import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
} from '@playwright/test';

import {
  electronLaunchEnv,
  assetCard,
  importFilesThroughBridge,
  openLinkedFolderImportMenu,
  resolveElectronExecutablePath,
  resolveSessionLogPath,
} from './electron-test-helpers';
import type { SerpentLibraryApi } from '../../src/shared/library-api';
import { removePathWithSyncRetry } from '../../src/worker/windows-fs-retry';

test.describe.configure({ timeout: 180_000 });

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const VALID_PNG_ALT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function killApplication(application: ElectronApplication): Promise<void> {
  const child = application.process();
  if (child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid !== undefined) {
    try {
      // Electron's UtilityProcess workers outlive a direct child kill on
      // Windows; terminate the whole app tree so the restart fixture releases
      // its SQLite and media handles before recovery is tested.
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
      });
    } catch {
      // The process may have exited between the exitCode check and taskkill.
    }
    await once(child, 'exit');
    return;
  }
  const descendants = (pid: number): number[] => {
    try {
      const output = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
      return output
        .split(/\s+/u)
        .filter(Boolean)
        .map(Number)
        .flatMap((childPid) => [childPid, ...descendants(childPid)]);
    } catch {
      return [];
    }
  };
  const descendantPids = descendants(child.pid ?? 0).reverse();
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  for (const descendant of descendantPids) {
    try {
      process.kill(descendant, 'SIGKILL');
    } catch {
      // The child may have exited with its parent already.
    }
  }
  await exited;
}

function readLatestImportOperation(libraryPath: string): string {
  const databasePath = path.join(libraryPath, '.serpent', 'library.db');
  const executablePath = resolveElectronExecutablePath();
  const script = [
    "const Database = require('better-sqlite3');",
    "const db = new Database(process.env.SERPENT_E2E_DB_PATH, { readonly: true });",
    "const row = db.prepare(\"SELECT status || '|' || COALESCE(error_code, '') AS value FROM file_operations WHERE kind = 'import' ORDER BY updated_at DESC LIMIT 1\").get();",
    "process.stdout.write(row?.value ?? '');",
    'db.close();',
  ].join('\n');
  return execFileSync(executablePath, ['-e', script], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      SERPENT_E2E_DB_PATH: databasePath,
    },
    encoding: 'utf8',
  }).trim();
}

test('recovers an interrupted import after a complete Electron process restart', async () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'serpent-file-operation-restart-e2e-'));
  const profilePath = path.join(temporaryRoot, 'user-data');
  const libraryName = '文件操作进程恢复';
  const libraryPath = path.join(temporaryRoot, libraryName);
  const stableSource = path.join(temporaryRoot, 'stable.png');
  const interruptedSource = path.join(temporaryRoot, 'interrupted.png');
  const interruptedDestination = path.join(libraryPath, 'Assets', 'interrupted.png');
  writeFileSync(stableSource, VALID_PNG);
  writeFileSync(interruptedSource, VALID_PNG_ALT);

  const executablePath = resolveElectronExecutablePath();
  const applicationDirectory = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
  const launch = (extra: NodeJS.ProcessEnv = {}) => electron.launch({
    args: [applicationDirectory],
    cwd: applicationDirectory,
    executablePath,
    env: electronLaunchEnv({
      SERPENT_E2E: '1',
      SERPENT_E2E_RESTORE_RECENT: '1',
      SERPENT_E2E_USER_DATA_PATH: profilePath,
      SERPENT_E2E_CREATE_PARENT_PATH: temporaryRoot,
      ...extra,
    }),
  });

  let application: ElectronApplication | undefined;
  try {
    application = await launch({ SERPENT_E2E_IMPORT_FILES: stableSource });
    const firstWindow = await application.firstWindow();
    await firstWindow.getByRole('button', { name: '创建资源库' }).click();
    await firstWindow.getByRole('textbox', { name: '名称' }).fill(libraryName);
    await firstWindow.getByRole('button', { name: '创建', exact: true }).click();
    await importFilesThroughBridge(firstWindow);
    await expect(firstWindow.getByText('stable.png', { exact: true })).toBeVisible();
    await application.close();
    application = undefined;

    application = await launch({
      SERPENT_E2E_IMPORT_FILES: interruptedSource,
      SERPENT_E2E_LIBRARY_TERMINATE_AT: 'crash-after-place',
    });
    const interruptedWindow = await application.firstWindow();
    await expect(
      interruptedWindow.getByRole('button', { name: `当前资源库 ${libraryName}` }),
    ).toBeVisible({ timeout: 30_000 });

    // Do not await the bridge call: the E2E-only Worker termination is meant
    // to leave the request without a response while its manifest/filesystem
    // state is durable. Kill the complete app as soon as placement is seen.
    const importPromise = interruptedWindow.evaluate(async () => {
      const bridge = (globalThis as typeof globalThis & {
        serpent: { library: { importFiles: (input: { libraryId: string }) => Promise<unknown>; listOpen: () => Promise<{ ok: boolean; value?: Array<{ libraryId: string }> }> } };
      }).serpent;
      const opened = await bridge.library.listOpen();
      const libraryId = opened.value?.[0]?.libraryId;
      if (!opened.ok || !libraryId) throw new Error('Expected an open library.');
      return bridge.library.importFiles({ libraryId });
    });
    void importPromise.catch(() => undefined);
    await expect.poll(
      () => existsSync(interruptedDestination),
      { timeout: 30_000, intervals: [50, 100, 250] },
    ).toBe(true);
    await killApplication(application);
    application = undefined;

    // Job leases intentionally outlive a crashed process for a bounded safety
    // window. Waiting past that window proves recovery is not merely relying
    // on a clean Worker shutdown path.
    await new Promise((resolve) => setTimeout(resolve, 16_000));

    application = await launch();
    const restartedWindow = await application.firstWindow();
    await expect(
      restartedWindow.getByRole('button', { name: `当前资源库 ${libraryName}` }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(restartedWindow.getByText('stable.png', { exact: true })).toBeVisible();
    await expect(restartedWindow.getByText('interrupted.png', { exact: true })).toHaveCount(0);

    // The recovery pass removes the placed file and marks the durable journal
    // explicitly; this checks DB state in addition to the visible card/disk.
    expect(existsSync(interruptedDestination)).toBe(false);
    const operationsPath = path.join(libraryPath, '.serpent', 'operations');
    expect(existsSync(operationsPath) ? readdirSync(operationsPath).length : 0).toBe(0);
    await application.close();
    application = undefined;
    expect(readLatestImportOperation(libraryPath)).toBe('rolled_back|PROCESS_INTERRUPTED');
  } finally {
    if (application && application.process().exitCode === null) await application.close();
    removePathWithSyncRetry(temporaryRoot, { retryLimit: 20, retryDelayMs: 200 });
  }
});

function replacementState(libraryPath: string) {
  const db = new DatabaseSync(path.join(libraryPath, '.serpent', 'library.db'), { readOnly: true });
  try {
    return {
      journal: db.prepare("SELECT status, operation_id FROM file_operations WHERE kind = 'linked-copy'").get(),
      linked: db.prepare("SELECT asset_id, current_revision_id, relative_file_path FROM assets WHERE location_kind = 'linked'").all(),
      managed: db.prepare("SELECT asset_id FROM assets WHERE location_kind = 'managed'").all(),
    };
  } finally {
    db.close();
  }
}

for (const boundary of ['stage', 'placement', 'commit']) {
  test(`recovers a linked replacement after terminating the Worker at ${boundary} and restarting Electron`, async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-linked-restart-'));
    const libraryName = '链接替换恢复';
    const libraryPath = path.join(root, libraryName);
    const linked = path.join(root, 'External');
    mkdirSync(linked);
    const destination = path.join(linked, 'Scene.PNG');
    const source = path.join(root, 'scene.png');
    writeFileSync(destination, VALID_PNG);
    const staging = boundary === 'stage';
    const incoming = staging
      ? await sharp({ create: { width: 1024, height: 1024, channels: 3, background: 'teal' } }).png({ compressionLevel: 0 }).toBuffer()
      : VALID_PNG_ALT;
    writeFileSync(source, incoming);
    const cwd = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
    const launch = (extra: NodeJS.ProcessEnv = {}) => electron.launch({
      args: [cwd], cwd, executablePath: resolveElectronExecutablePath(),
      env: electronLaunchEnv({
        SERPENT_E2E: '1', SERPENT_E2E_HIDE_WINDOW: '1', SERPENT_E2E_RESTORE_RECENT: '1',
        SERPENT_E2E_USER_DATA_PATH: path.join(root, 'profile'),
        SERPENT_E2E_CREATE_PARENT_PATH: root, ...extra,
      }),
    });

    let application: ElectronApplication | undefined;
    try {
      application = await launch({
        SERPENT_E2E_IMPORT_FILES: source, SERPENT_E2E_LINKED_SOURCE: linked,
        SERPENT_E2E_LIBRARY_TERMINATE_AT: staging ? 'crash-linked-copy-during-stage' : `crash-linked-copy-after-${boundary}`,
      });
      const window = await application.firstWindow();
      await window.getByRole('button', { name: '创建资源库' }).click();
      await window.getByRole('textbox', { name: '名称' }).fill(libraryName);
      await window.getByRole('button', { name: '创建', exact: true }).click();
      await importFilesThroughBridge(window);
      const assetId = await assetCard(window, 'scene.png').getAttribute('data-asset-id');
      await openLinkedFolderImportMenu(application, window);
      const external = window.getByRole('button', { name: 'External', exact: true });
      await expect(external.locator('.nav-count')).toHaveText('1');
      const targetFolderId = await external.getAttribute('data-nav-folder-id');
      if (!assetId || !targetFolderId) throw new Error('Missing move fixture');
      const before = replacementState(libraryPath);
      expect(before.linked).toHaveLength(1);
      expect(before.managed).toEqual([{ asset_id: assetId }]);
      const logPath = resolveSessionLogPath(path.join(root, 'profile', 'logs'));
      const move = window.evaluate(async ({ assetId, targetFolderId }) => {
        const api = (globalThis as typeof globalThis & { serpent: { library: SerpentLibraryApi } }).serpent.library;
        const open = await api.listOpen();
        if (!open.ok || !open.value[0]) throw new Error('Missing library.');
        return api.moveAssets({
          libraryId: open.value[0].libraryId, assetIds: [assetId], targetFolderId, conflictStrategy: 'replace',
        });
      }, { assetId, targetFolderId });
      void move.catch(() => undefined);
      const committed = boundary === 'commit';
      const expectedStatus = committed ? 'committed' : 'applying';
      await expect.poll(() => replacementState(libraryPath).journal?.status, { timeout: 15_000 }).toBe(expectedStatus);
      await expect.poll(() => readFileSync(logPath, 'utf8').split(/\r?\n/u).filter(Boolean)
        .map(line => JSON.parse(line) as { scope?: string; context?: { code?: number } })
        .find(event => event.scope === 'worker.exit')?.context?.code).toBe(86);
      const interrupted = replacementState(libraryPath);
      const directory = path.join(libraryPath, '.serpent', 'operations', String(interrupted.journal?.operation_id));
      if (staging) {
        const partial = readFileSync(path.join(directory, 'writing'));
        expect(partial.length).toBeGreaterThan(0);
        expect(partial.length).toBeLessThan(incoming.length);
        expect(partial.equals(incoming.subarray(0, partial.length))).toBe(true);
        expect(readFileSync(destination)).toEqual(VALID_PNG);
      } else {
        expect(readFileSync(path.join(directory, '0'))).toEqual(VALID_PNG);
        expect(readFileSync(destination)).toEqual(incoming);
      }
      await killApplication(application);
      application = undefined;
      // Restart immediately while the previous owner's lease is still live
      // for placement, and after expiry for the committed cleanup path.
      if (committed) await new Promise(resolve => setTimeout(resolve, 16_000));
      application = await launch();
      const restarted = await application.firstWindow();
      await expect(restarted.getByRole('button', { name: `当前资源库 ${libraryName}` })).toBeVisible({ timeout: 30_000 });
      await expect(restarted.getByRole('button', { name: 'External', exact: true }).locator('.nav-count')).toHaveText('1');
      await expect.poll(() => replacementState(libraryPath).journal, { timeout: 20_000 }).toBeUndefined();
      const recovered = replacementState(libraryPath);
      expect(recovered.journal).toBeUndefined();
      expect(existsSync(directory)).toBe(false);
      expect(readFileSync(destination)).toEqual(committed ? VALID_PNG_ALT : VALID_PNG);
      expect(readFileSync(path.join(libraryPath, 'Assets', 'scene.png')).equals(incoming)).toBe(true);
      expect(recovered.managed).toEqual(before.managed);
      expect(recovered.linked).toHaveLength(1);
      expect(recovered.linked[0]!.asset_id).toEqual(before.linked[0]!.asset_id);
      expect(recovered.linked[0]!.relative_file_path).toBe('Scene.PNG');
      if (committed) {
        expect(recovered.linked[0]!.current_revision_id).not.toEqual(before.linked[0]!.current_revision_id);
      } else {
        expect(recovered.linked).toEqual(before.linked);
      }
    } finally {
      if (application && application.process().exitCode === null) await application.close();
      removePathWithSyncRetry(root, { retryLimit: 20, retryDelayMs: 200 });
    }
  });
}
