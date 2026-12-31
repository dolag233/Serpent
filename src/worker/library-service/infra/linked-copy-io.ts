import { createHash } from 'node:crypto';
import {
  closeSync, constants, copyFileSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync,
} from 'node:fs';
import { type LibraryJobLease, renewJobLeaseIfDue } from '../../library-write-coordinator';
import { LibraryServiceError } from './domain-models-and-errors';
import { copyFileExclusive, sha256FileAtPath } from './process-and-fs-runtime';

export function fileDigest(file: string, lease?: LibraryJobLease): string {
  if (!lstatSync(file).isFile()) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  return sha256FileAtPath(file, lease && (() => renewJobLeaseIfDue(lease)));
}

/** A new file is ours to roll back only while the exact inode and timestamps
 * captured before publication still match. Renames change ctime. Do not re-hash every new file. */
export function placementIdentity(file: string): string | undefined {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) return undefined;
  return createHash('sha256').update([
    stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.birthtimeNs,
  ].join(':')).digest('hex');
}

const CHUNK = 1024 * 1024;

/** Keep cheap native copies for small files and APFS clones. A blocking
 * full-file copy on a slow share would starve the lease heartbeat. */
export function copyWithLease(source: string, destination: string, lease: LibraryJobLease, size: bigint,
  onFirstChunk?: () => void,
) {
  renewJobLeaseIfDue(lease);
  if (!onFirstChunk && size <= BigInt(CHUNK)) {
    copyFileExclusive(source, destination);
    return;
  }
  if (!onFirstChunk && process.platform === 'darwin' && constants.COPYFILE_FICLONE_FORCE) {
    try {
      copyFileSync(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error;
      // Unsupported volume or cross-device copy. Continue with exclusive creation.
    }
  }
  const input = openSync(source, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
  try {
    const stat = fstatSync(input);
    if (!stat.isFile()) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
    const output = openSync(destination, 'wx', stat.mode & 0o777);
    try {
      const buffer = Buffer.allocUnsafe(CHUNK);
      let read = 0;
      while ((read = readSync(input, buffer, 0, CHUNK, null)) > 0) {
        let offset = 0;
        while (offset < read) {
          const count = writeSync(output, buffer, offset, read - offset);
          if (count <= 0) throw new LibraryServiceError('LIBRARY_IO_ERROR');
          offset += count;
        }
        renewJobLeaseIfDue(lease);
        onFirstChunk?.();
        onFirstChunk = undefined;
      }
    } finally {
      closeSync(output);
    }
  } finally {
    closeSync(input);
  }
}

function reservation(operationId: string, index: number) {
  return Buffer.from('Serpent linked transfer ' + operationId + ' ' + index);
}

export function isReservation(file: string, operationId: string, index: number) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  const marker = reservation(operationId, index);
  return stat?.isFile() && stat.size === marker.length && readFileSync(file).equals(marker);
}

/** Publish atomically without overwriting a file added after preflight.
 * Volumes without hard links need an exclusive, recoverable reservation. */
export function publishLinkedFile(staged: string, destination: string, operationId: string, index: number) {
  try {
    linkSync(staged, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code || !['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EACCES'].includes(code)) throw error;
    writeFileSync(destination, reservation(operationId, index), { flag: 'wx' });
    if (!isReservation(destination, operationId, index)) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
    renameSync(staged, destination);
    return;
  }
  unlinkSync(staged);
}

/** Backups normally move by atomic rename. For external volumes only remove
 * the linked original after independently checking the staged bytes. */
export function saveLinkedBackup(destination: string, backup: string, original: string, lease: LibraryJobLease) {
  if (fileDigest(destination, lease) !== original) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  lease.assertCurrent();
  try {
    renameSync(destination, backup);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    const temporary = backup + '.partial';
    copyWithLease(destination, temporary, lease, lstatSync(destination, { bigint: true }).size);
    if (fileDigest(temporary, lease) !== original || fileDigest(destination, lease) !== original) {
      throw new LibraryServiceError('ASSET_STATE_CONFLICT');
    }
    lease.assertCurrent();
    renameSync(temporary, backup);
    unlinkSync(destination);
  }
}

export function restoreLinkedBackup(
  backup: string, destination: string, original: string, incoming: string, lease: LibraryJobLease, staged: string,
) {
  if (fileDigest(backup, lease) !== original) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  const present = lstatSync(destination, { throwIfNoEntry: false });
  if (present) {
    const current = fileDigest(destination, lease);
    if (current === original) return;
    if (current !== incoming) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
  }
  lease.assertCurrent();
  try {
    renameSync(backup, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    // Stage on the target volume so interruption leaves the old backup
    // and the published destination intact until the final atomic rename.
    copyWithLease(backup, staged, lease, lstatSync(backup, { bigint: true }).size);
    if (fileDigest(staged, lease) !== original ||
        (present ? fileDigest(destination, lease) !== incoming : lstatSync(destination, { throwIfNoEntry: false }))) {
      throw new LibraryServiceError('ASSET_STATE_CONFLICT');
    }
    lease.assertCurrent();
    renameSync(staged, destination);
  }
}
