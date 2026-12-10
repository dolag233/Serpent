import { createHash } from 'node:crypto';
import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { pluginIdSchema } from '../plugins/plugin-manifest';
import { PLUGIN_FILES_DIRECTORY_NAME } from '../plugins/plugin-data-directory';
import {
  PLUGIN_LIBRARY_DATA_DIRECTORY,
  PLUGIN_LIBRARY_SETTINGS_DIRECTORY,
} from '../plugins/plugin-package';

export type PluginDataFootprint = {
  readonly totalBytes: number;
  readonly fileCount: number;
};

export type PluginDataCleanupScopeInput = {
  readonly userDataDirectory: string;
  readonly pluginId: string;
  readonly scope?: 'user' | 'library';
  readonly libraryDirectory?: string;
  readonly libraryId?: string;
};

function assertPathContainedWithin(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  if (!resolvedCandidate.startsWith(prefix)) {
    throw new Error(`Refusing to access plugin data path outside allowed root: ${resolvedCandidate}`);
  }
  return resolvedCandidate;
}

function candidatePluginDataPaths(input: PluginDataCleanupScopeInput): string[] {
  const pluginId = pluginIdSchema.parse(input.pluginId);
  if (pluginId.includes('..') || pluginId.includes('/') || pluginId.includes('\\')) {
    throw new Error(`Invalid pluginId for data cleanup: ${pluginId}`);
  }
  const paths: string[] = [];

  if (input.scope !== 'library') {
    const userStorageRoot = path.join(input.userDataDirectory, 'plugin-storage');
    const userFilesRoot = path.join(input.userDataDirectory, PLUGIN_FILES_DIRECTORY_NAME);
    const userDefaultsRoot = path.join(input.userDataDirectory, 'plugin-settings', 'defaults');
    paths.push(
      assertPathContainedWithin(userStorageRoot, path.join(userStorageRoot, pluginId)),
      assertPathContainedWithin(userFilesRoot, path.join(userFilesRoot, pluginId)),
      assertPathContainedWithin(userDefaultsRoot, path.join(userDefaultsRoot, `${pluginId}.json`)),
    );
  }

  if (input.libraryId !== undefined && input.libraryId.trim() !== '') {
    const libraryHash = createHash('sha256').update(input.libraryId).digest('hex');
    const overridesRoot = path.join(input.userDataDirectory, 'plugin-settings', 'overrides', libraryHash);
    paths.push(
      assertPathContainedWithin(overridesRoot, path.join(overridesRoot, `${pluginId}.json`)),
    );
  }

  if (input.libraryDirectory !== undefined && input.libraryDirectory.trim() !== '') {
    const serpentMetaRoot = path.join(input.libraryDirectory, '.serpent');
    paths.push(
      assertPathContainedWithin(
        serpentMetaRoot,
        path.join(input.libraryDirectory, PLUGIN_LIBRARY_DATA_DIRECTORY, `${pluginId}.json`),
      ),
      assertPathContainedWithin(
        serpentMetaRoot,
        path.join(input.libraryDirectory, '.serpent', PLUGIN_FILES_DIRECTORY_NAME, pluginId),
      ),
      assertPathContainedWithin(
        serpentMetaRoot,
        path.join(input.libraryDirectory, PLUGIN_LIBRARY_SETTINGS_DIRECTORY, `${pluginId}.json`),
      ),
    );
  }

  return [...new Set(paths)];
}

async function measurePath(targetPath: string): Promise<{ bytes: number; files: number }> {
  let stats;
  try {
    stats = await lstat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { bytes: 0, files: 0 };
    }
    return { bytes: 0, files: 0 };
  }
  if (stats.isSymbolicLink()) return { bytes: 0, files: 0 };
  if (stats.isFile()) {
    return { bytes: stats.size, files: 1 };
  }
  if (!stats.isDirectory()) return { bytes: 0, files: 0 };

  let bytes = 0;
  let files = 0;
  let entries;
  try {
    entries = await readdir(targetPath, { withFileTypes: true });
  } catch {
    return { bytes: 0, files: 0 };
  }
  for (const entry of entries) {
    const child = await measurePath(path.join(targetPath, entry.name));
    bytes += child.bytes;
    files += child.files;
  }
  return { bytes, files };
}

/**
 * Calculates total stored configuration, KV storage, document, and cache file
 * bytes owned by a plugin so the uninstall dialog can display its footprint.
 */
export async function calculatePluginDataFootprint(
  input: PluginDataCleanupScopeInput,
): Promise<PluginDataFootprint> {
  const targets = candidatePluginDataPaths(input);
  let totalBytes = 0;
  let fileCount = 0;
  for (const target of targets) {
    const measured = await measurePath(target);
    totalBytes += measured.bytes;
    fileCount += measured.files;
  }
  return { totalBytes, fileCount };
}

/**
 * Removes stored plugin configuration, KV storage, documents, and cache files.
 */
export async function cleanupPluginData(
  input: PluginDataCleanupScopeInput,
): Promise<{ removedBytes: number; removedFiles: number }> {
  const before = await calculatePluginDataFootprint(input);
  const targets = candidatePluginDataPaths(input);
  for (const target of targets) {
    await rm(target, { recursive: true, force: true });
  }
  return {
    removedBytes: before.totalBytes,
    removedFiles: before.fileCount,
  };
}
