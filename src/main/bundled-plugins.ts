import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import {
  compareSemver,
  parseSemver,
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
  packageHash: pluginSha256Schema.optional(),
  external: z.boolean().optional(),
  pendingHash: pluginSha256Schema.optional(),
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
  try {
    await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await rename(tempPath, stateFilePath);
  } finally {
    await rm(tempPath, { force: true });
  }
}

/**
 * Seeds bundled official plugins into the user-scoped store on first launch.
 * Upgrade only previously seeded official packages. Respect removals and local installs.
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
  for (const entry of manifest.plugins) {
    let seeded = state.seeded[entry.pluginId];
    const existing = existingUserPackages.find(pkg =>
      (pkg.status === 'valid' ? pkg.package.lock : pkg.package).pluginId === entry.pluginId);
    const previous = existing?.status === 'valid' ? existing.package : undefined;
    if (!seeded && existing) {
      state.seeded[entry.pluginId] = {
        version: previous?.lock.version ?? entry.version,
        seededAt: new Date().toISOString(),
        external: true,
      };
      stateDirty = true;
      skipped.push(entry.pluginId);
      continue;
    }
    try {
      // Installation and device preferences live in different stores. Resume only
      // the exact verified package for which we wrote intent before replacement.
      if (previous && seeded?.pendingHash === previous.lock.packageHash
        && previous.lock.source.kind === 'github' && previous.lock.source.repository === entry.repository) {
        if (seeded.packageHash) {
          await input.manager.followBundledUpgrade(entry.pluginId, seeded.packageHash, previous.lock.packageHash);
        } else {
          await input.manager.chooseResolution({
            libraryId: GLOBAL_RUNTIME_SCOPE, pluginId: entry.pluginId,
            selection: 'use-global', packageHash: previous.lock.packageHash,
          });
        }
        seeded = { version: previous.lock.version, packageHash: previous.lock.packageHash, seededAt: new Date().toISOString() };
        state.seeded[entry.pluginId] = seeded;
        stateDirty = true;
      }
      if (seeded?.pendingHash && !seeded.packageHash && !existing) seeded = undefined;
      if (seeded && (!previous || seeded.external
        || compareSemver(parseSemver(entry.version)!, parseSemver(previous.lock.version)!) <= 0
        || previous.lock.version !== seeded.version
        || (seeded.packageHash && seeded.packageHash !== previous.lock.packageHash)
        || previous.lock.source.kind !== 'github'
        || previous.lock.source.repository !== entry.repository
        || previous.lock.source.fingerprint !== `github:${entry.repository}`
        || !await input.manager.mayUpgradeBundle(entry.pluginId, previous.lock.packageHash))) {
        skipped.push(entry.pluginId);
        continue;
      }
      const archivePath = path.join(input.bundledDirectory, entry.assetFileName);
      const archive = await readFile(archivePath);
      const actualSha256 = createHash('sha256').update(archive).digest('hex');
      if (actualSha256 !== entry.sha256) {
        throw new Error(`Bundled plugin SHA-256 mismatch for ${entry.pluginId}.`);
      }

      const result = await input.manager.installFromArchive({
        archive,
        expectedBundle: {
          pluginId: entry.pluginId, version: entry.version, previous,
          beforeInstall: async pendingHash => {
            state.seeded[entry.pluginId] = {
              version: previous?.lock.version ?? entry.version,
              packageHash: previous?.lock.packageHash,
              seededAt: seeded?.seededAt ?? new Date().toISOString(),
              pendingHash,
            };
            await writeSeedStateAtomic(input.stateFilePath, state);
          },
        },
        scope: 'user',
        source: {
          kind: 'github',
          repository: entry.repository,
          ref: entry.releaseTag,
          commitSha: entry.sha256,
          fingerprint: `github:${entry.repository}`,
        },
      });
      if (previous) {
        await input.manager.followBundledUpgrade(entry.pluginId, previous.lock.packageHash, result.package.lock.packageHash);
      } else {
        await input.manager.chooseResolution({
          libraryId: GLOBAL_RUNTIME_SCOPE,
          pluginId: result.package.lock.pluginId,
          selection: 'use-global',
          packageHash: result.package.lock.packageHash,
        });
      }

      state.seeded[entry.pluginId] = {
        version: result.package.lock.version,
        packageHash: result.package.lock.packageHash,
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
