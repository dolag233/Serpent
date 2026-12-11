import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import {
  pluginIdSchema,
  pluginSha256Schema,
  semverSchema,
} from '../plugins/plugin-manifest';
import {
  GLOBAL_RUNTIME_SCOPE,
  type PluginPackageManager,
} from './plugin-package-manager';

const bundledPluginManifestEntrySchema = z.strictObject({
  pluginId: pluginIdSchema,
  version: semverSchema,
  repository: z.url(),
  releaseTag: z.string().min(1).max(255),
  assetFileName: z
    .string()
    .min(1)
    .max(255)
    .refine(
      (value) => !value.includes('/') && !value.includes('\\') && value !== '.' && value !== '..',
      'Bundled plugin assetFileName must be a single file name.',
    ),
  sha256: pluginSha256Schema,
});

export const bundledPluginsManifestSchema = z.strictObject({
  version: z.literal(1),
  plugins: z.array(bundledPluginManifestEntrySchema).max(32),
});
export type BundledPluginsManifest = z.infer<typeof bundledPluginsManifestSchema>;

const seededRecordSchema = z.strictObject({
  version: semverSchema,
  seededAt: z.string().datetime(),
});

export const bundledPluginsSeedStateSchema = z.strictObject({
  version: z.literal(1),
  seeded: z.record(z.string(), seededRecordSchema),
});
export type BundledPluginsSeedState = z.infer<typeof bundledPluginsSeedStateSchema>;

export type BundledPluginsLogger = {
  info(scope: string, message: string, context?: Record<string, unknown>): void;
  error(scope: string, error: unknown, context?: Record<string, unknown>): void;
};

/**
 * Resolves the bundled plugin directory in packaged or local dev builds.
 */
export function resolveBundledPluginsDirectory(input: {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
}): string {
  return input.isPackaged
    ? path.join(input.resourcesPath, 'resources', 'bundled-plugins')
    : path.join(input.appPath, 'resources', 'bundled-plugins');
}

async function readSeedState(stateFilePath: string): Promise<BundledPluginsSeedState> {
  try {
    const raw = JSON.parse(await readFile(stateFilePath, 'utf8')) as unknown;
    const parsed = bundledPluginsSeedStateSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  } catch {
    // Missing or malformed seed state falls back to a fresh state object.
  }
  return { version: 1, seeded: {} };
}

async function writeSeedStateAtomic(
  stateFilePath: string,
  state: BundledPluginsSeedState,
): Promise<void> {
  const parent = path.dirname(stateFilePath);
  await mkdir(parent, { recursive: true });
  const tempPath = `${stateFilePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(tempPath, stateFilePath);
}

/**
 * Seeds bundled official plugins into the user-scoped store on first launch.
 * Previously seeded or already-installed user plugins are skipped so user
 * uninstalls and external updates are always respected.
 */
export async function seedBundledPlugins(input: {
  bundledDirectory: string;
  stateFilePath: string;
  manager: PluginPackageManager;
  logger?: BundledPluginsLogger;
}): Promise<{ installed: string[]; skipped: string[]; failed: string[] }> {
  const installed: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];

  const manifestPath = path.join(input.bundledDirectory, 'manifest.json');
  let manifest: BundledPluginsManifest;
  try {
    const rawManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
    manifest = bundledPluginsManifestSchema.parse(rawManifest);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return { installed, skipped, failed };
    }
    input.logger?.error('plugin.bundled.manifest-invalid', error);
    return { installed, skipped, failed };
  }

  const state = await readSeedState(input.stateFilePath);
  let stateDirty = false;

  const existingUserPackages = await input.manager.listInstalled({
    scope: 'user',
    integrity: 'metadata',
  });
  const installedUserIds = new Set<string>();
  for (const pkg of existingUserPackages) {
    if (pkg.status === 'valid') {
      installedUserIds.add(pkg.package.lock.pluginId);
    }
  }

  for (const entry of manifest.plugins) {
    if (Object.prototype.hasOwnProperty.call(state.seeded, entry.pluginId)) {
      skipped.push(entry.pluginId);
      continue;
    }

    if (installedUserIds.has(entry.pluginId)) {
      state.seeded[entry.pluginId] = {
        version: entry.version,
        seededAt: new Date().toISOString(),
      };
      stateDirty = true;
      skipped.push(entry.pluginId);
      continue;
    }

    try {
      const archivePath = path.join(input.bundledDirectory, entry.assetFileName);
      const archive = await readFile(archivePath);
      const actualSha256 = createHash('sha256').update(archive).digest('hex');
      if (actualSha256 !== entry.sha256) {
        throw new Error(`Bundled plugin SHA-256 mismatch for ${entry.pluginId}.`);
      }

      const result = await input.manager.installFromArchive({
        archive,
        scope: 'user',
        source: {
          kind: 'github',
          repository: entry.repository,
          ref: entry.releaseTag,
          commitSha: entry.sha256,
          fingerprint: `github:${entry.repository}`,
        },
      });
      await input.manager.chooseResolution({
        libraryId: GLOBAL_RUNTIME_SCOPE,
        pluginId: result.package.lock.pluginId,
        selection: 'use-global',
        packageHash: result.package.lock.packageHash,
      });

      state.seeded[entry.pluginId] = {
        version: result.package.lock.version,
        seededAt: new Date().toISOString(),
      };
      stateDirty = true;
      installed.push(entry.pluginId);
      input.logger?.info('plugin.bundled.seeded', 'Seeded bundled plugin into user scope.', {
        pluginId: result.package.lock.pluginId,
        version: result.package.lock.version,
      });
    } catch (error) {
      input.logger?.error('plugin.bundled.seed-failed', error, {
        pluginId: entry.pluginId,
      });
      failed.push(entry.pluginId);
    }
  }

  if (stateDirty) {
    try {
      await writeSeedStateAtomic(input.stateFilePath, state);
    } catch (error) {
      input.logger?.error('plugin.bundled.state-write-failed', error);
    }
  }

  return { installed, skipped, failed };
}
