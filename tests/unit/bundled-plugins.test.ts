import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import AdmZip from 'adm-zip';
import { afterEach, describe, expect, it } from 'vitest';

import {
  resolveBundledPluginsDirectory,
  seedBundledPlugins,
} from '../../src/main/bundled-plugins';
import { PluginPackageManager } from '../../src/main/plugin-package-manager';
import { PLUGIN_API_VERSION } from '../../src/plugins/plugin-manifest';

const BUNDLED_DIR = path.resolve(process.cwd(), 'resources', 'bundled-plugins');

function bundledEntry(id: string) {
  const manifest = JSON.parse(readFileSync(path.join(BUNDLED_DIR, 'manifest.json'), 'utf8')) as {
    plugins: Array<{ pluginId: string; version: string; assetFileName: string }>;
  };
  const entry = manifest.plugins.find(plugin => plugin.pluginId === id);
  if (!entry) throw new Error('Missing bundled plugin ' + id);
  return entry;
}

const renamerEntry = bundledEntry('com.dolag.serpent.renamer');
const converter = bundledEntry('com.dolag.serpent.media-converter');
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createManager(userDataDirectory: string): PluginPackageManager {
  return new PluginPackageManager({
    userDataDirectory,
    deviceId: 'bundled-test-device',
    serpentVersion: '0.3.12',
    pluginApiVersion: PLUGIN_API_VERSION,
    platform: process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : 'win32',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    nodeAbi: Number(process.versions.modules) || 139,
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('bundled-plugins', () => {
  it('resolves bundled plugins path differently for packaged and dev runs', () => {
    expect(
      resolveBundledPluginsDirectory({
        isPackaged: false,
        resourcesPath: '/app-resources',
        appPath: '/workspace',
      }),
    ).toBe(path.join('/workspace', 'resources', 'bundled-plugins'));

    expect(
      resolveBundledPluginsDirectory({
        isPackaged: true,
        resourcesPath: '/app-resources',
        appPath: '/workspace',
      }),
    ).toBe(path.join('/app-resources', 'resources', 'bundled-plugins'));
  });

  it('seeds official bundled plugins once into user scope and enables them by default', async () => {
    const userData = createTempDir('serpent-bundled-user-');
    const libraryDir = createTempDir('serpent-bundled-lib-');
    const stateFilePath = path.join(userData, 'plugins', 'bundled-plugins-seeded.json');
    const manager = createManager(userData);

    const first = await seedBundledPlugins({
      bundledDirectory: BUNDLED_DIR,
      stateFilePath,
      manager,
    });
    expect(first.failed).toEqual([]);
    expect(first.skipped).toEqual([]);
    expect(first.installed).toEqual([
      'com.dolag.serpent.renamer',
      'com.dolag.serpent.media-converter',
    ]);

    const installed = await manager.listInstalled({ scope: 'user', integrity: 'verify' });
    const installedIds = installed
      .filter((entry) => entry.status === 'valid')
      .map((entry) => entry.package.lock.pluginId);
    expect(installedIds).toContain('com.dolag.serpent.renamer');
    expect(installedIds).toContain('com.dolag.serpent.media-converter');

    for (const pluginId of ['com.dolag.serpent.renamer', 'com.dolag.serpent.media-converter']) {
      const resolution = await manager.resolve({
        libraryId: 'lib-sample',
        libraryDirectory: libraryDir,
        pluginId,
      });
      expect(resolution.status).toBe('resolved');
    }

    const seededJson = JSON.parse(readFileSync(stateFilePath, 'utf8')) as {
      version: number;
      seeded: Record<string, { version: string; seededAt: string }>;
    };
    expect(seededJson.version).toBe(1);
    expect(seededJson.seeded['com.dolag.serpent.renamer']?.version).toBe(renamerEntry.version);
    expect(seededJson.seeded['com.dolag.serpent.media-converter']?.version).toBe(converter.version);

    // Second run is idempotent and skips both.
    const second = await seedBundledPlugins({
      bundledDirectory: BUNDLED_DIR,
      stateFilePath,
      manager,
    });
    expect(second.installed).toEqual([]);
    expect(second.failed).toEqual([]);
    expect(second.skipped).toEqual([
      'com.dolag.serpent.renamer',
      'com.dolag.serpent.media-converter',
    ]);
  });

  it.each(['follow-latest', 'pinned', 'disabled', 'interrupted'] as const)('handles a newer verified bundle with %s', async policy => {
    const userData = createTempDir('serpent-bundle-upgrade-');
    const stateFilePath = path.join(userData, 'seed.json');
    const manager = createManager(userData);
    const options = { bundledDirectory: BUNDLED_DIR, stateFilePath, manager };
    await seedBundledPlugins(options);
    const next = createTempDir('serpent-bundle-new-');
    const manifest = JSON.parse(readFileSync(path.join(BUNDLED_DIR, 'manifest.json'), 'utf8'));
    const entry = manifest.plugins[0];
    const archive = new AdmZip(path.join(BUNDLED_DIR, entry.assetFileName));
    const plugin = JSON.parse(archive.readAsText('serpent-plugin.json'));
    plugin.version = '0.99.0';
    archive.updateFile('serpent-plugin.json', Buffer.from(JSON.stringify(plugin)));
    const bytes = archive.toBuffer();
    Object.assign(entry, { version: plugin.version, releaseTag: 'v' + plugin.version,
      sha256: createHash('sha256').update(bytes).digest('hex') });
    writeFileSync(path.join(next, entry.assetFileName), bytes);
    writeFileSync(path.join(next, 'manifest.json'), JSON.stringify({ version: 1, plugins: [entry] }));
    const lookup = { libraryId: 'test', libraryDirectory: userData, pluginId: plugin.id };
    const current = await manager.resolve(lookup);
    if (current.status !== 'resolved') throw new Error('Missing seeded plugin');
    await manager.chooseResolution({ libraryId: lookup.libraryId, pluginId: plugin.id,
      ...(policy === 'disabled' ? { selection: 'disabled' as const } : {
        selection: 'use-global' as const, packageHash: current.package.lock.packageHash, updatePolicy: policy === 'interrupted' ? 'follow-latest' as const : policy,
      }) });
    if (policy === 'interrupted') {
      manager.followBundledUpgrade = async () => { throw new Error('Simulated interruption after lock commit'); };
    }
    const result = await seedBundledPlugins({ ...options, bundledDirectory: next });
    expect(result.failed).toEqual(policy === 'interrupted' ? [plugin.id] : []);
    expect(result.installed).toEqual(['pinned', 'interrupted'].includes(policy) ? [] : [plugin.id]);
    const restarted = createManager(userData);
    const replay = await seedBundledPlugins({ ...options, manager: restarted, bundledDirectory: next });
    expect(replay.failed).toEqual([]);
    expect(replay.installed).toEqual([]);
    const after = await restarted.resolve(lookup);
    if (policy === 'disabled') expect(after.status).toBe('disabled');
    else expect(after).toMatchObject({ status: 'resolved', package: {
      lock: { version: policy === 'pinned' ? current.package.lock.version : plugin.version },
    } });
  });

  it('does not reinstall a bundled plugin after the user uninstalls it', async () => {
    const userData = createTempDir('serpent-bundled-uninstall-');
    const stateFilePath = path.join(userData, 'plugins', 'bundled-plugins-seeded.json');
    const manager = createManager(userData);

    await seedBundledPlugins({
      bundledDirectory: BUNDLED_DIR,
      stateFilePath,
      manager,
    });
    await manager.uninstall({
      scope: 'user',
      pluginId: 'com.dolag.serpent.renamer',
      version: renamerEntry.version,
    });

    const afterUninstall = await seedBundledPlugins({
      bundledDirectory: BUNDLED_DIR,
      stateFilePath,
      manager,
    });
    expect(afterUninstall.installed).toEqual([]);
    expect(afterUninstall.skipped).toEqual([
      'com.dolag.serpent.renamer',
      'com.dolag.serpent.media-converter',
    ]);

    const remainingIds = (await manager.listInstalled({ scope: 'user', integrity: 'metadata' }))
      .filter((entry) => entry.status === 'valid')
      .map((entry) => entry.package.lock.pluginId);
    expect(remainingIds).not.toContain('com.dolag.serpent.renamer');
    expect(remainingIds).toContain('com.dolag.serpent.media-converter');
  });

  it('records already-installed user plugins in seed state without overwriting', async () => {
    const userData = createTempDir('serpent-bundled-existing-');
    const stateFilePath = path.join(userData, 'plugins', 'bundled-plugins-seeded.json');
    const manager = createManager(userData);

    const renamerBytes = readFileSync(
      path.join(BUNDLED_DIR, renamerEntry.assetFileName),
    );
    await manager.installFromArchive({
      archive: renamerBytes,
      scope: 'user',
      source: {
        kind: 'local-package',
        fingerprint: `local-package:${createHash('sha256').update(renamerBytes).digest('hex')}`,
      },
    });

    const result = await seedBundledPlugins({
      bundledDirectory: BUNDLED_DIR,
      stateFilePath,
      manager,
    });
    expect(result.skipped).toEqual(['com.dolag.serpent.renamer']);
    expect(result.installed).toEqual(['com.dolag.serpent.media-converter']);

    const installed = await manager.listInstalled({ scope: 'user', integrity: 'metadata' });
    const renamer = installed.find(
      (entry) => entry.status === 'valid' && entry.package.lock.pluginId === 'com.dolag.serpent.renamer',
    );
    expect(renamer?.status === 'valid' ? renamer.package.lock.source.kind : undefined).toBe('local-package');
  });

  it('rejects tampered archive bytes without throwing or installing', async () => {
    const userData = createTempDir('serpent-bundled-tamper-user-');
    const fakeBundledDir = createTempDir('serpent-bundled-tamper-dir-');
    const stateFilePath = path.join(userData, 'plugins', 'bundled-plugins-seeded.json');
    const manager = createManager(userData);

    copyFileSync(path.join(BUNDLED_DIR, 'manifest.json'), path.join(fakeBundledDir, 'manifest.json'));
    writeFileSync(path.join(fakeBundledDir, renamerEntry.assetFileName), 'tampered');
    copyFileSync(
      path.join(BUNDLED_DIR, converter.assetFileName),
      path.join(fakeBundledDir, converter.assetFileName),
    );

    const errors: string[] = [];
    const result = await seedBundledPlugins({
      bundledDirectory: fakeBundledDir,
      stateFilePath,
      manager,
      logger: {
        info() {},
        error(_scope, _err, ctx) {
          if (typeof ctx?.pluginId === 'string') errors.push(ctx.pluginId);
        },
      },
    });

    expect(result.failed).toEqual(['com.dolag.serpent.renamer']);
    expect(result.installed).toEqual(['com.dolag.serpent.media-converter']);
    expect(errors).toEqual(['com.dolag.serpent.renamer']);

    const installedIds = (await manager.listInstalled({ scope: 'user', integrity: 'metadata' }))
      .filter((entry) => entry.status === 'valid')
      .map((entry) => entry.package.lock.pluginId);
    expect(installedIds).not.toContain('com.dolag.serpent.renamer');
    expect(installedIds).toContain('com.dolag.serpent.media-converter');
  });
});
