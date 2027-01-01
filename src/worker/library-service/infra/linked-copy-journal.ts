import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { portableRelativePathSchema } from '../../../shared/asset-types';
import { linkedAssetDirectory } from '../../../shared/linked-folder-tree';
import { normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import { DEFAULT_LIBRARY_WRITE_LEASE_DURATION_MS, LibraryWriteCoordinator, renewJobLeaseIfDue, type LibraryJobLease } from '../../library-write-coordinator';
import type { LibraryServiceHost } from '../service-host';
import { LibraryServiceError, type OpenLibrary, type OperationRow, UUID } from './domain-models-and-errors';
import { sameSourceSnapshot, sourceSnapshot } from './process-and-fs-runtime';
import { type LinkedOutput, type LinkedTarget, requireFreeSpace } from './linked-copy-plan';
import { copyWithLease, fileDigest, isReservation, placementIdentity, publishLinkedFile, restoreLinkedBackup, saveLinkedBackup } from './linked-copy-io';

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const manifestSchema = z.strictObject({
  kind: z.literal('linked-copy'),
  version: z.literal(1),
  linkedFolderId: z.string().regex(UUID),
  directory: digest,
  externalStage: z.boolean(),
  files: z.array(z.strictObject({
    relativePath: portableRelativePathSchema,
    replacement: z.strictObject({ original: digest, incoming: digest }).nullable(),
  })).nonempty(),
});
type Manifest = z.infer<typeof manifestSchema>;

// A relink or a different directory mounted under the same name must not
// receive a previous directory's backup. Never store external paths in the log.
function directoryIdentity(directory: string): string {
  const stat = lstatSync(directory, { bigint: true });
  if (!stat.isDirectory()) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  return createHash('sha256').update(JSON.stringify([realpathSync(directory), String(stat.dev), String(stat.ino)])).digest('hex');
}

function operationPath(host: LibraryServiceHost, library: OpenLibrary, id: string): string {
  if (!UUID.test(id)) throw new LibraryServiceError('LIBRARY_CORRUPT');
  const directory = path.join(host.assertSafeOperationsRoot(library.summary.libraryPath), id);
  host.assertSafeOperationPath(directory);
  return directory;
}

function warnLinkedCopy(host: LibraryServiceHost, library: OpenLibrary, error: unknown, committed: boolean) {
  const libraryId = library.summary.libraryId;
  host.diagnose('linked-folder.copy-recovery', error, { libraryId, committed });
  // Startup recovery can run before the renderer has subscribed.
  library.summary.linkedTransferWarning = committed ? 'cleanup' : 'recovery';
  host.options.onAssetsChanged?.({
    type: 'asset.changed', libraryId, changedCount: 1, missingCount: 0, source: 'client',
    linkedTransferWarning: committed ? 'cleanup' : 'recovery',
  });
}

function stagePath(directory: string, target: string, external: boolean) {
  // Always on the destination volume. The external fallback uses the same
  // always-ignored filename prefix as other temporary filesystem entries.
  return external
    ? path.join(target, '._serpent-' + path.basename(directory) + '.tmp')
    : path.join(directory, 'writing');
}

function clearStage(staged: string) {
  const stat = lstatSync(staged, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  unlinkSync(staged);
}

function rollback(host: LibraryServiceHost, library: OpenLibrary, directory: string, manifest: Manifest, lease: LibraryJobLease) {
  const target = host.resolveLinkedDirectoryMutationTarget(
    library, manifest.linkedFolderId, linkedAssetDirectory(manifest.files[0]!.relativePath),
  );
  if (directoryIdentity(target.absolutePath) !== manifest.directory) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  const staged = stagePath(directory, target.absolutePath, manifest.externalStage);
  clearStage(staged);
  const failures: unknown[] = [];
  const receipt = path.join(directory, 'placed');
  const receiptStat = lstatSync(receipt, { throwIfNoEntry: false });
  if (receiptStat && (!receiptStat.isFile() || receiptStat.size > manifest.files.length * 64)) {
    throw new LibraryServiceError('LIBRARY_CORRUPT');
  }
  const placed = receiptStat ? readFileSync(receipt, 'ascii') : '';
  for (const [index, file] of manifest.files.entries()) {
    try {
      renewJobLeaseIfDue(lease);
      const backup = path.join(directory, String(index));
      const proof = placed.slice(index * 64, (index + 1) * 64);
      if (file.replacement ? !lstatSync(backup, { throwIfNoEntry: false }) : proof.length !== 64) continue;
      const relative = normalizeRelativeAssetPath(file.relativePath);
      if (linkedAssetDirectory(relative) !== target.relativePath) throw new LibraryServiceError('LIBRARY_CORRUPT');
      const destination = path.join(target.absolutePath, path.posix.basename(relative));
      if (isReservation(destination, path.basename(directory), index)) unlinkSync(destination);
      if (file.replacement) {
        restoreLinkedBackup(backup, destination, file.replacement.original, file.replacement.incoming, lease, staged);
      } else if (placementIdentity(destination) === proof) {
        lease.assertCurrent();
        unlinkSync(destination);
      }
    } catch (error) {
      // Other backups may still be restorable. Retain any unresolved ones.
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Linked copy recovery incomplete');
}

function retryAfterLease(host: LibraryServiceHost, library: OpenLibrary) {
  if (library.linkedCopyRetry) return;
  const { libraryId } = library.summary;
  library.linkedCopyRetry = setTimeout(() => {
    delete library.linkedCopyRetry;
    if (host.openById.get(libraryId) !== library) return;
    try {
      // Re-read the current status. A live owner might have committed meanwhile.
      host.retryPendingLinkedCopies(libraryId);
      if (!library.linkedCopyRetry && !library.summary.linkedTransferWarning) {
        host.emitAssetsChanged(libraryId, 1, 'client', true);
      }
    } catch (error) {
      warnLinkedCopy(host, library, error, false);
    }
  }, DEFAULT_LIBRARY_WRITE_LEASE_DURATION_MS);
  library.linkedCopyRetry.unref();
}

/** Return true while the operation directory must be excluded from orphan cleanup. */
export function recoverLinkedCopy(
  host: LibraryServiceHost, library: OpenLibrary, row: OperationRow,
  currentLease?: LibraryJobLease,
): boolean {
  const coordinator = new LibraryWriteCoordinator(library.writeConnection, library.summary.libraryId);
  let lease = currentLease;
  try {
    if (!lease && coordinator.hasLiveJobLease(row.operation_id)) {
      retryAfterLease(host, library);
      return true;
    }
    lease ??= coordinator.claimJobOnce(row.operation_id);
    lease.assertCurrent();
    if (!currentLease) {
      // The active owner could have finished between the SELECT and our claim.
      const current = library.connection.prepare(
        "SELECT operation_id, status, manifest_json FROM file_operations WHERE operation_id = ? AND kind = 'linked-copy'",
      ).get(row.operation_id) as OperationRow | undefined;
      if (!current) return false;
      row = current;
    }
    const directory = operationPath(host, library, row.operation_id);
    if (row.status === 'applying') {
      rollback(host, library, directory, manifestSchema.parse(JSON.parse(row.manifest_json)), lease);
    } else if (row.status !== 'committed') {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    lease.assertCurrent();
    if (currentLease && row.status === 'committed') host.failAt('committed-cleanup');
    host.removeOperation(directory);
    library.connection.prepare("DELETE FROM file_operations WHERE kind = 'linked-copy' AND operation_id = ?").run(row.operation_id);
    return false;
  } catch (error) {
    warnLinkedCopy(host, library, error, row.status === 'committed');
    return true;
  } finally {
    if (!currentLease && lease) release(host, lease);
  }
}

function release(host: LibraryServiceHost, lease: LibraryJobLease) {
  try { lease.release(); } catch (error) { host.diagnose('linked-folder.copy-lease-release', error); }
}

// Read applying manifests in the same transaction as reconciliation. This
// covers an already-running second Worker, including the linked watcher.
export function pendingLinkedPaths(library: OpenLibrary) {
  const rows = library.connection.prepare(
    "SELECT manifest_json FROM file_operations WHERE kind = 'linked-copy' AND status = 'applying'",
  ).all() as OperationRow[];
  if (!rows.length) return;
  const paths = new Set<string>();
  for (const row of rows) {
    const manifest = manifestSchema.parse(JSON.parse(row.manifest_json));
    for (const file of manifest.files) {
      paths.add([manifest.linkedFolderId, portablePathIdentity(file.relativePath)].join('\u0000'));
    }
  }
  return paths;
}

export function prepareLinkedCopy(
  host: LibraryServiceHost, library: OpenLibrary, target: LinkedTarget, plan: LinkedOutput[],
) {
  const operationId = randomUUID();
  const directory = operationPath(host, library, operationId);
  const replacements = plan.filter(item => item.replace);
  const destinationFor = (relativePath: string) => path.join(target.absolutePath, path.posix.basename(relativePath));
  const externalStage = lstatSync(library.summary.libraryPath).dev !== lstatSync(target.absolutePath).dev;
  const staged = stagePath(directory, target.absolutePath, externalStage);
  if (externalStage && lstatSync(staged, { throwIfNoEntry: false })) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  if (replacements.length && externalStage) {
    requireFreeSpace(library.summary.libraryPath, replacements.reduce((sum, item) =>
      sum + lstatSync(destinationFor(item.relativePath), { bigint: true }).size, 0n));
  }
  const manifest = manifestSchema.parse({
    kind: 'linked-copy', version: 1, linkedFolderId: target.linkedFolderId,
    directory: directoryIdentity(target.absolutePath), externalStage,
    files: plan.map(item => ({
      relativePath: item.relativePath,
      replacement: item.replace ? {
        original: fileDigest(destinationFor(item.relativePath)), incoming: fileDigest(item.sourcePath),
      } : null,
    })),
  });
  const lease = new LibraryWriteCoordinator(library.writeConnection, library.summary.libraryId).claimJobOnce(operationId);
  const row: OperationRow = {
    operation_id: operationId, kind: 'linked-copy', status: 'applying',
    manifest_json: JSON.stringify(manifest), error_code: null,
  };
  const identities: string[] = [];
  let receipt: number | undefined;
  const closeReceipt = () => {
    if (receipt === undefined) return;
    const descriptor = receipt;
    receipt = undefined;
    closeSync(descriptor);
  };
  try {
    const now = new Date().toISOString();
    library.connection.prepare(`INSERT INTO file_operations(operation_id, kind, status, manifest_json, created_at, updated_at)
      VALUES (?, 'linked-copy', 'applying', ?, ?, ?)`).run(operationId, row.manifest_json, now, now);
    mkdirSync(directory, { recursive: true });
    host.assertSafeOperationPath(directory);
    receipt = openSync(path.join(directory, 'placed'), 'wx');
  } catch (error) {
    recoverLinkedCopy(host, library, row, lease);
    release(host, lease);
    throw error;
  }
  return {
    place(index: number) {
      const file = manifest.files[index]!;
      const item = plan[index]!;
      const destination = destinationFor(file.relativePath);
      renewJobLeaseIfDue(lease);
      if (directoryIdentity(target.absolutePath) !== manifest.directory) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
      const stopAt = 'crash-linked-copy-during-stage';
      const inject = host.options.failAt === stopAt || (Array.isArray(host.options.failAt) && host.options.failAt.includes(stopAt));
      copyWithLease(item.sourcePath, staged, lease, item.snapshot.size, inject ? () => host.failAt(stopAt) : undefined);
      // Stable across link/rename. Write before publication, never after.
      const identity = placementIdentity(staged);
      if (!identity || writeSync(receipt!, identity, index * 64, 'ascii') !== 64) {
        throw new LibraryServiceError('LIBRARY_IO_ERROR');
      }
      identities.push(identity);
      if (file.replacement) saveLinkedBackup(destination, path.join(directory, String(index)), file.replacement.original, lease);
      lease.assertCurrent();
      try {
        publishLinkedFile(staged, destination, operationId, index);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new LibraryServiceError('ASSET_STATE_CONFLICT');
        throw error;
      }
    },
    commit(register: () => string[]) {
      closeReceipt();
      // A progress callback or another app can change the first file while
      // the last one is being copied. Verify all pairs before deleting sources.
      for (const [index, file] of manifest.files.entries()) {
        renewJobLeaseIfDue(lease);
        const item = plan[index]!;
        const destination = destinationFor(file.relativePath);
        if (placementIdentity(destination) !== identities[index] ||
            !sameSourceSnapshot(item.snapshot, sourceSnapshot(lstatSync(item.sourcePath, { bigint: true }))) ||
            (file.replacement && fileDigest(destination, lease) !== file.replacement.incoming)) {
          throw new LibraryServiceError('ASSET_STATE_CONFLICT');
        }
      }
      host.failAt('crash-linked-copy-after-placement');
      const ids = library.connection.transaction(() => {
        const ids = register();
        lease.assertCurrent();
        library.connection.prepare("UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?")
          .run(new Date().toISOString(), operationId);
        return ids;
      })();
      row.status = 'committed';
      host.failAt('crash-linked-copy-after-commit');
      return ids;
    },
    finish() {
      closeReceipt();
      recoverLinkedCopy(host, library, row, lease);
    },
    release() {
      try { closeReceipt(); } finally { release(host, lease); }
    },
  };
}
