import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  calculatePluginDataFootprint,
  cleanupPluginData,
} from '../../src/main/plugin-data-cleanup';
import { createPluginPackageRequestHandler } from '../../src/main/plugin-package-ipc';
import type { PluginPackageManager } from '../../src/main/plugin-package-manager';
import type { PluginActivationCoordinator } from '../../src/main/plugin-activation-coordinator';
import { nextPluginViewState } from '../../src/renderer/plugin-iframe-view-host';

describe('plugin safe teardown, data cleanup, and view timeout isolation', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('awaits safe teardown BEFORE deleting plugin files during uninstall', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'serpent-teardown-'));
    tempDirs.push(userDataDir);

    const order: string[] = [];
    const coordinator = {
      teardownPlugin: vi.fn(async () => {
        order.push('teardown:start');
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push('teardown:done');
      }),
    } as unknown as PluginActivationCoordinator;

    const manager = {
      userDataDirectory: userDataDir,
      uninstall: vi.fn(async () => {
        order.push('manager:uninstall');
      }),
      listInstalled: vi.fn(async () => []),
      getSafeMode: vi.fn(async () => false),
      getGlobalAutoUpdatePreference: vi.fn(async () => false),
    } as unknown as PluginPackageManager;

    const handler = createPluginPackageRequestHandler({
      manager,
      activationCoordinator: coordinator,
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async () => undefined,
    });

    const response = await handler({
      type: 'plugin-manager.uninstall',
      scope: 'user',
      pluginId: 'acme.worker-plugin',
      version: '1.0.0',
    });

    expect(response.ok).toBe(true);
    expect(order).toEqual(['teardown:start', 'teardown:done', 'manager:uninstall']);
  });

  it('awaits safe teardown BEFORE disabling a plugin via resolve', async () => {
    const order: string[] = [];
    const coordinator = {
      teardownPlugin: vi.fn(async () => {
        order.push('teardown:start');
        await new Promise((resolve) => setTimeout(resolve, 15));
        order.push('teardown:done');
      }),
    } as unknown as PluginActivationCoordinator;

    const manager = {
      chooseResolution: vi.fn(async () => {
        order.push('manager:chooseResolution');
      }),
      listInstalled: vi.fn(async () => []),
      getSafeMode: vi.fn(async () => false),
      getGlobalAutoUpdatePreference: vi.fn(async () => false),
    } as unknown as PluginPackageManager;

    const handler = createPluginPackageRequestHandler({
      manager,
      activationCoordinator: coordinator,
      resolveLibraryDirectory: async () => '/tmp/lib-1',
      chooseLocalPackage: async () => undefined,
    });

    const response = await handler({
      type: 'plugin-manager.resolve',
      libraryId: 'lib-1',
      pluginId: 'acme.worker-plugin',
      selection: 'disabled',
    });

    expect(response.ok).toBe(true);
    expect(order).toEqual(['teardown:start', 'teardown:done', 'manager:chooseResolution']);
  });

  it('calculates plugin data/cache footprint and removes files when cleanupPluginData runs', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'serpent-footprint-user-'));
    const libraryDir = await mkdtemp(path.join(os.tmpdir(), 'serpent-footprint-lib-'));
    tempDirs.push(userDataDir, libraryDir);

    const pluginId = 'acme.cache-heavy';
    const userStorageFile = path.join(userDataDir, 'plugin-storage', pluginId, 'user.json');
    const userCacheFile = path.join(userDataDir, 'plugin-files', pluginId, 'cache.bin');
    const userSettingsFile = path.join(userDataDir, 'plugin-settings', 'defaults', `${pluginId}.json`);
    const libStorageFile = path.join(libraryDir, '.serpent', 'plugin-data', `${pluginId}.json`);

    await mkdir(path.dirname(userStorageFile), { recursive: true });
    await mkdir(path.dirname(userCacheFile), { recursive: true });
    await mkdir(path.dirname(userSettingsFile), { recursive: true });
    await mkdir(path.dirname(libStorageFile), { recursive: true });

    await writeFile(userStorageFile, '{"a":1}', 'utf8');
    await writeFile(userCacheFile, Buffer.alloc(2048, 0x42));
    await writeFile(userSettingsFile, '{"theme":"dark"}', 'utf8');
    await writeFile(libStorageFile, '{"cached":true}', 'utf8');

    const footprint = await calculatePluginDataFootprint({
      userDataDirectory: userDataDir,
      libraryDirectory: libraryDir,
      pluginId,
      scope: 'user',
    });
    expect(footprint.fileCount).toBe(4);
    expect(footprint.totalBytes).toBeGreaterThan(2048);

    const cleaned = await cleanupPluginData({
      userDataDirectory: userDataDir,
      libraryDirectory: libraryDir,
      pluginId,
      scope: 'user',
    });
    expect(cleaned.removedFiles).toBe(4);
    expect(cleaned.removedBytes).toBe(footprint.totalBytes);

    await expect(stat(userCacheFile)).rejects.toThrow();
    await expect(stat(userSettingsFile)).rejects.toThrow();

    const afterFootprint = await calculatePluginDataFootprint({
      userDataDirectory: userDataDir,
      libraryDirectory: libraryDir,
      pluginId,
      scope: 'user',
    });
    expect(afterFootprint).toEqual({ totalBytes: 0, fileCount: 0 });
  });

  it('never touches user library assets or sibling plugin data and rejects traversal plugin IDs', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'serpent-safe-user-'));
    const libraryDir = await mkdtemp(path.join(os.tmpdir(), 'serpent-safe-lib-'));
    tempDirs.push(userDataDir, libraryDir);

    const userAsset = path.join(libraryDir, 'images', 'hero.png');
    const siblingPluginData = path.join(libraryDir, '.serpent', 'plugin-data', 'acme.other.json');
    const targetPluginData = path.join(libraryDir, '.serpent', 'plugin-data', 'acme.target.json');
    await mkdir(path.dirname(userAsset), { recursive: true });
    await mkdir(path.dirname(siblingPluginData), { recursive: true });
    await writeFile(userAsset, Buffer.from('PNGDATA'));
    await writeFile(siblingPluginData, '{"keep":true}', 'utf8');
    await writeFile(targetPluginData, '{"remove":true}', 'utf8');

    const cleaned = await cleanupPluginData({
      userDataDirectory: userDataDir,
      libraryDirectory: libraryDir,
      pluginId: 'acme.target',
      scope: 'library',
    });
    expect(cleaned.removedFiles).toBe(1);
    await expect(stat(userAsset)).resolves.toBeDefined();
    await expect(stat(siblingPluginData)).resolves.toBeDefined();
    await expect(stat(targetPluginData)).rejects.toThrow();

    await expect(cleanupPluginData({
      userDataDirectory: userDataDir,
      libraryDirectory: libraryDir,
      pluginId: '../escape',
      scope: 'user',
    })).rejects.toThrow();
    await expect(calculatePluginDataFootprint({
      userDataDirectory: userDataDir,
      libraryDirectory: libraryDir,
      pluginId: 'a..b',
      scope: 'user',
    })).rejects.toThrow();
  });

  it('transitions iframe view lifecycle to crashed on load-timeout while loading, ignoring once ready', () => {
    expect(nextPluginViewState('loading', { type: 'load-timeout' })).toBe('crashed');
    expect(nextPluginViewState('reloading', { type: 'load-timeout' })).toBe('crashed');
    expect(nextPluginViewState('ready', { type: 'load-timeout' })).toBe('ready');
    expect(nextPluginViewState('disposed', { type: 'load-timeout' })).toBe('disposed');
  });
});
