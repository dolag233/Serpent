import { existsSync, lstatSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { linkedAssetDirectory } from '../../../shared/linked-folder-tree';
import { normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import { sqliteAllInChunks } from '../../sqlite-in';
import type { LibraryServiceHost } from '../service-host';
import { LibraryServiceError, type OpenLibrary, type SourceSnapshot, serviceError } from './domain-models-and-errors';
import { copyNameCandidates, FS_NAME_COMPONENT_LIMIT, sourceSnapshot } from './process-and-fs-runtime';

export type LinkedTarget = ReturnType<LibraryServiceHost['resolveLinkedDirectoryMutationTarget']>;
export interface LinkedOutput {
  assetId: string;
  sourcePath: string;
  snapshot: SourceSnapshot;
  relativePath: string;
  replace: boolean;
}

export function requireFreeSpace(directory: string, bytes: bigint, available?: (directory: string) => bigint) {
  if (bytes === 0n) return;
  try {
    const space = available?.(directory) ?? (() => {
      const stat = statfsSync(directory, { bigint: true });
      return stat.bavail * stat.bsize;
    })();
    if (space < bytes) throw new LibraryServiceError('DISK_FULL');
  } catch (error) {
    throw serviceError(error, 'LIBRARY_IO_ERROR');
  }
}

/** Resolve names before touching disk so recovery and other open Workers
 * know exactly which paths are in flight, including keep-both suffixes. */
export function planLinkedCopy(
  host: LibraryServiceHost, library: OpenLibrary, target: LinkedTarget,
  input: Parameters<LibraryServiceHost['copyAssetsToLinkedFolder']>[0],
  rows: Array<{ asset_id: string; location_kind: 'managed' | 'linked'; linked_folder_id: string | null; relative_file_path: string }>,
): LinkedOutput[] {
  const strategy = input.conflictStrategy;
  const requested = (name: string) => normalizeRelativeAssetPath(path.posix.join(target.relativePath, name));
  const existing = sqliteAllInChunks<string, { relative_file_path: string; path_identity: string }>({
    connection: library.connection,
    values: rows.map(row => portablePathIdentity(requested(path.posix.basename(row.relative_file_path)))),
    buildSql: ids => `SELECT relative_file_path, path_identity FROM assets
      WHERE location_kind = 'linked' AND linked_folder_id = ? AND deleted_at IS NULL AND path_identity IN (${ids})`,
    bind: chunk => [target.linkedFolderId, ...chunk],
  });
  const spellings = new Map(existing.map(row => [row.path_identity, row.relative_file_path]));
  const suffixTaken = library.connection.prepare(
    `SELECT 1 FROM assets WHERE location_kind = 'linked' AND linked_folder_id = ? AND path_identity = ?`,
  );
  const occupied = new Set<string>();
  const plan: LinkedOutput[] = [];
  const byId = new Map(rows.map(row => [row.asset_id, row]));
  // Resolve each selected sequence as a unit in the user's selection order.
  // A skipped group must not consume the names of its non-conflicting frames.
  const membership = strategy === 'skip' && input.moving && host.catalogVisibilityPresence(library).sequenceFrames
    ? sqliteAllInChunks<string, { asset_id: string; sequence_id: string }>({
        connection: library.connection, values: input.assetIds,
        buildSql: ids => `SELECT asset_id, sequence_id FROM asset_sequence_frames WHERE asset_id IN (${ids})`,
      }) : [];
  const sequence = new Map(membership.map(item => [item.asset_id, item.sequence_id]));
  const groups = new Map<string, typeof rows>();
  for (const id of input.assetIds) {
    const key = sequence.get(id) ?? id;
    const group = groups.get(key) ?? [];
    group.push(byId.get(id)!);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (strategy === 'skip' && group.some(row => {
      const name = path.posix.basename(row.relative_file_path);
      const key = portablePathIdentity(requested(name));
      return spellings.has(key) || occupied.has(key) || existsSync(path.join(target.absolutePath, name));
    })) continue;
    for (const row of group) {
      const sourcePath = row.location_kind === 'managed'
        ? host.folderPath(library, row.relative_file_path)
        : host.linkedAssetPath(library, row.linked_folder_id, row.relative_file_path);
      const stat = lstatSync(sourcePath, { bigint: true, throwIfNoEntry: false });
      if (!stat) throw new LibraryServiceError('ASSET_NOT_FOUND');
      if (!stat.isFile()) throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
      const name = path.posix.basename(row.relative_file_path);
      let relativePath = requested(name);
      const indexed = spellings.get(portablePathIdentity(relativePath));
      const conflict = () => occupied.has(portablePathIdentity(relativePath)) ||
        existsSync(path.join(target.absolutePath, path.posix.basename(relativePath)));
      let replace = false;
      if (strategy !== 'skip' && (indexed || conflict())) {
        if (strategy === 'keep-both') {
          let found = false;
          for (let suffix = 2; suffix < 10_000 && !found; suffix++) {
            const candidate = copyNameCandidates(name, suffix).find(value => Buffer.byteLength(value) <= FS_NAME_COMPONENT_LIMIT);
            if (!candidate) continue;
            relativePath = requested(candidate);
            found = !conflict() && !suffixTaken.get(target.linkedFolderId, portablePathIdentity(relativePath));
          }
          if (!found) throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'NAME_NOT_SUPPORTED' });
        } else {
          relativePath = indexed ?? relativePath;
          const destination = path.join(target.absolutePath, path.posix.basename(relativePath));
          if (linkedAssetDirectory(relativePath) !== target.relativePath || occupied.has(portablePathIdentity(relativePath)) ||
              host.transferPathKey(sourcePath) === host.transferPathKey(destination)) {
            throw new LibraryServiceError('ASSET_STATE_CONFLICT');
          }
          if (!lstatSync(destination, { throwIfNoEntry: false })?.isFile()) {
            throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'UNSUPPORTED_FILE_ENTRY' });
          }
          replace = true;
        }
      }
      occupied.add(portablePathIdentity(relativePath));
      plan.push({ assetId: row.asset_id, sourcePath, relativePath, snapshot: sourceSnapshot(stat), replace });
    }
  }
  const bytes = plan.reduce((sum, item) => sum + item.snapshot.size, 0n);
  requireFreeSpace(target.absolutePath, bytes, host.options.linkedDestinationAvailableBytesForTests);
  return plan;
}
