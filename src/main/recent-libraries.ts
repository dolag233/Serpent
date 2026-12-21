import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import {
  RECENT_LIBRARIES_LIMIT,
  type RecentLibraryEntry,
} from '../shared/recent-libraries';
import { quarantineUnreadableUserFile } from './unreadable-user-file';

/**
 * Recent libraries store (`<userData>/recent-library.json`).
 *
 * Schema v2: `{ version: 2, activePath, libraries: [{ path, name, lastOpenedAt }] }`.
 * - `libraries` is most-recent-first, deduped by path, capped at RECENT_LIBRARIES_LIMIT entries.
 * - `activePath` records the last successful open for startup restore.
 *   Explicitly closing that library clears the restore target.
 *
 * Schema v1 files (`{ version: 1, libraryPath, updatedAt }`) are migrated
 * transparently on read: the single library becomes the first entry (name from
 * the path basename until the next open re-stamps it with the display name) and
 * stays the active-path hint, because a v1 file only existed while that
 * library was open at quit.
 *
 * Reading is deliberately tolerant. The file belongs to the user, not to one
 * Serpent version, so an update (or a switch back to an older build) must never
 * cost them their library list:
 * - unknown fields, on the file or on a single entry, are ignored on read and
 *   written back unchanged by this module;
 * - a file written by a newer schema version is still read as long as it has a
 *   `libraries` array, and keeps its version number when saved;
 * - one invalid entry only drops that entry, never the whole list;
 * - a file that cannot be understood at all is copied aside (see
 *   `unreadable-user-file.ts`) before the empty fallback can replace it.
 *
 * This module is Electron-free so vitest can exercise it directly; callers pass
 * the absolute store file path.
 */

const recentLibraryFileV1Schema = z.strictObject({
  version: z.literal(1),
  libraryPath: z.string(),
  updatedAt: z.string(),
});

/**
 * Persisted entry. Loose on purpose: fields added by other versions pass
 * through unchanged. A malformed optional `libraryId` is ignored rather than
 * invalidating the entry.
 */
const storedEntrySchema = z.looseObject({
  libraryId: z.string().uuid().optional().catch(undefined),
  path: z.string().min(1),
  name: z.string().min(1),
  lastOpenedAt: z.string().min(1),
});

type StoredEntry = z.infer<typeof storedEntrySchema>;

type RecentLibraryFile = {
  /** Unknown top-level fields, preserved across rewrites. */
  readonly rest: Readonly<Record<string, unknown>>;
  readonly version: number;
  readonly activePath: string | null;
  readonly libraries: readonly StoredEntry[];
};

type ErrorSink = ((error: unknown) => void) | undefined;

export function recentLibraryPersistenceEnabled(): boolean {
  return (
    process.env.SERPENT_E2E !== '1' ||
    process.env.SERPENT_E2E_RESTORE_RECENT === '1'
  );
}

/**
 * 自动打开上次使用的资源库（Serpent-85a9b0）：生产环境默认开启；打开失败
 * （丢失/断开/不兼容）走优雅回退（只记日志、停留 idle，用户仍可从切换器
 * 选择其他库），不会阻塞启动表面。E2E 隔离重启测试仍需
 * SERPENT_E2E_RESTORE_RECENT=1 显式开启。
 */
export function recentLibraryAutoOpenEnabled(): boolean {
  if (process.env.SERPENT_E2E === '1') {
    return process.env.SERPENT_E2E_RESTORE_RECENT === '1';
  }
  return true;
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function migrateV1(parsed: z.infer<typeof recentLibraryFileV1Schema>): RecentLibraryFile {
  if (!path.isAbsolute(parsed.libraryPath)) {
    return { rest: {}, version: 2, activePath: null, libraries: [] };
  }
  return {
    rest: {},
    version: 2,
    activePath: parsed.libraryPath,
    libraries: [
      {
        path: parsed.libraryPath,
        name: path.basename(parsed.libraryPath),
        lastOpenedAt: parsed.updatedAt,
      },
    ],
  };
}

/** Returns null only when the content cannot be understood as a library list. */
function parseRecentLibraryFile(raw: string): RecentLibraryFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;

  const v1 = recentLibraryFileV1Schema.safeParse(record);
  if (v1.success) return migrateV1(v1.data);

  if (!Array.isArray(record.libraries)) return null;
  const { version, activePath, libraries, ...rest } = record;
  const entries: StoredEntry[] = [];
  for (const candidate of libraries as unknown[]) {
    const entry = storedEntrySchema.safeParse(candidate);
    if (entry.success && path.isAbsolute(entry.data.path)) entries.push(entry.data);
  }
  return {
    rest,
    version: typeof version === 'number' && Number.isInteger(version) && version >= 2 ? version : 2,
    activePath:
      typeof activePath === 'string' && path.isAbsolute(activePath) ? activePath : null,
    libraries: entries.slice(0, RECENT_LIBRARIES_LIMIT),
  };
}

function readRecentLibraryFile(
  filePath: string,
  onError?: ErrorSink,
): RecentLibraryFile | null {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    if (!isNotFound(error)) onError?.(error);
    return null;
  }
  const file = parseRecentLibraryFile(raw);
  if (file === null) {
    // Nothing here is understood; the next successful open will start a new
    // list. Keep what was there so it can still be recovered.
    const copy = quarantineUnreadableUserFile(filePath, onError);
    if (copy?.created) {
      onError?.(new Error('recent-library.json could not be read; a copy was kept next to it.'));
    }
  }
  return file;
}

function writeRecentLibraryFile(
  filePath: string,
  data: RecentLibraryFile,
  onError?: ErrorSink,
): boolean {
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    writeFileSync(
      temporary,
      JSON.stringify({
        ...data.rest,
        version: data.version,
        activePath: data.activePath,
        libraries: data.libraries,
      }),
      {
        encoding: 'utf8',
        mode: 0o600,
        flush: true,
      },
    );
    renameSync(temporary, filePath);
    chmodSync(filePath, 0o600);
    return true;
  } catch (error) {
    onError?.(error);
    try {
      unlinkSync(temporary);
    } catch {
      // Best-effort cleanup; the original write failure is already reported.
    }
    return false;
  }
}

function emptyFile(): RecentLibraryFile {
  return { rest: {}, version: 2, activePath: null, libraries: [] };
}

function upsertEntry(
  entries: readonly StoredEntry[],
  entry: StoredEntry,
): StoredEntry[] {
  return [
    entry,
    ...entries.filter((existing) => existing.path !== entry.path),
  ].slice(0, RECENT_LIBRARIES_LIMIT);
}

/** The IPC contract only carries the known fields. */
function toPublicEntry(entry: StoredEntry): RecentLibraryEntry {
  return {
    ...(entry.libraryId === undefined ? {} : { libraryId: entry.libraryId }),
    path: entry.path,
    name: entry.name,
    lastOpenedAt: entry.lastOpenedAt,
  };
}

/** Lists the known libraries, most recently opened first. */
export function readRecentLibraryEntries(
  filePath: string,
  onError?: ErrorSink,
): RecentLibraryEntry[] {
  if (!recentLibraryPersistenceEnabled()) return [];
  return (readRecentLibraryFile(filePath, onError)?.libraries ?? []).map(toPublicEntry);
}

/** Returns the stored active-path hint, or null. */
export function readActiveLibraryPath(
  filePath: string,
  onError?: ErrorSink,
): string | null {
  if (!recentLibraryPersistenceEnabled()) return null;
  return readRecentLibraryFile(filePath, onError)?.activePath ?? null;
}

/**
 * Records a successful library open: bumps the entry to the front (deduped by
 * path, re-stamped name + timestamp), caps the list, and marks it as the
 * active-path hint. Returns the persisted list (empty when persistence is
 * gated off or the write failed).
 */
export function rememberRecentLibrary(
  filePath: string,
  entry: { path: string; name: string; libraryId?: string },
  options?: { now?: Date; onError?: ErrorSink },
): RecentLibraryEntry[] {
  if (!recentLibraryPersistenceEnabled()) return [];
  const next: StoredEntry = {
    ...(entry.libraryId === undefined ? {} : { libraryId: entry.libraryId }),
    path: entry.path,
    name: entry.name,
    lastOpenedAt: (options?.now ?? new Date()).toISOString(),
  };
  const current = readRecentLibraryFile(filePath, options?.onError) ?? emptyFile();
  const libraries = upsertEntry(current.libraries, next);
  if (
    !writeRecentLibraryFile(
      filePath,
      { ...current, activePath: entry.path, libraries },
      options?.onError,
    )
  ) {
    return [];
  }
  return libraries.map(toPublicEntry);
}

/**
 * Clears the restart-restore target on explicit library close while keeping
 * the library in the recent list so it stays reachable from 其他资源库.
 */
export function clearActiveRecentLibrary(
  filePath: string,
  closingLibraryId: string,
  onError?: ErrorSink,
): void {
  if (!recentLibraryPersistenceEnabled()) return;
  const current = readRecentLibraryFile(filePath, onError);
  if (!current?.activePath) return;
  // A switch opens the next library before closing the previous one.
  // Legacy entries without an ID retain the original close behavior.
  const active = current.libraries.find((entry) => entry.path === current.activePath);
  if (active?.libraryId !== undefined && active.libraryId !== closingLibraryId) return;
  writeRecentLibraryFile(filePath, { ...current, activePath: null }, onError);
}

/**
 * Removes a library path from the recent list after disk deletion (Serpent-9i8).
 * Also clears activePath when it pointed at the deleted library.
 */
export function removeRecentLibrary(
  filePath: string,
  libraryPath: string,
  onError?: ErrorSink,
): void {
  if (!recentLibraryPersistenceEnabled()) return;
  const current = readRecentLibraryFile(filePath, onError);
  if (!current) return;
  const libraries = current.libraries.filter((entry) => entry.path !== libraryPath);
  const activePath =
    current.activePath === libraryPath ? null : current.activePath;
  writeRecentLibraryFile(filePath, { ...current, activePath, libraries }, onError);
}

/**
 * Checks whether a Serpent library directory exists on disk with its
 * `.serpent/library.db` catalog file.
 */
export function isSerpentLibraryAvailableOnDisk(libraryPath: string): boolean {
  try {
    if (!existsSync(libraryPath)) return false;
    if (!statSync(libraryPath).isDirectory()) return false;
    const dbPath = path.join(libraryPath, '.serpent', 'library.db');
    return existsSync(dbPath) && statSync(dbPath).isFile();
  } catch {
    return false;
  }
}

/**
 * Annotates recent library entries with live `offline` status by probing disk.
 */
export function annotateRecentLibraryAvailability(
  entries: readonly RecentLibraryEntry[],
  isAvailable: (libraryPath: string) => boolean = isSerpentLibraryAvailableOnDisk,
): RecentLibraryEntry[] {
  return entries.map((entry) => ({
    ...entry,
    offline: !isAvailable(entry.path),
  }));
}

/**
 * Updates an existing recent library entry to point at a relocated library
 * directory on disk, deduplicating if `newPath` already exists in the list.
 */
export function relinkRecentLibrary(
  filePath: string,
  oldPath: string,
  newPath: string,
  options?: { name?: string; onError?: ErrorSink },
): RecentLibraryEntry[] {
  if (!recentLibraryPersistenceEnabled()) return [];
  const current = readRecentLibraryFile(filePath, options?.onError);
  if (!current) return [];
  const targetIndex = current.libraries.findIndex((entry) => entry.path === oldPath);
  if (targetIndex === -1) return current.libraries.map(toPublicEntry);

  const existing = current.libraries[targetIndex]!;
  const updatedEntry: StoredEntry = {
    ...existing,
    path: newPath,
    name: options?.name ?? existing.name,
  };
  const deduped: StoredEntry[] = [];
  for (let i = 0; i < current.libraries.length; i += 1) {
    const item = current.libraries[i]!;
    if (i === targetIndex) {
      deduped.push(updatedEntry);
    } else if (item.path !== newPath) {
      deduped.push(item);
    }
  }
  const libraries = deduped.slice(0, RECENT_LIBRARIES_LIMIT);
  const activePath = current.activePath === oldPath ? newPath : current.activePath;
  if (!writeRecentLibraryFile(filePath, { ...current, activePath, libraries }, options?.onError)) {
    return current.libraries.map(toPublicEntry);
  }
  return libraries.map(toPublicEntry);
}
