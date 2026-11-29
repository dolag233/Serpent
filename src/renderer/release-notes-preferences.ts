import { compareSemver, parseSemver } from "../plugins/plugin-manifest";

export const RELEASE_NOTES_LAST_SEEN_VERSION_KEY =
  "serpent.releaseNotes.lastSeenVersion";

export interface ReleaseNotesStorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): ReleaseNotesStorageLike | undefined {
  return (globalThis as { localStorage?: ReleaseNotesStorageLike }).localStorage;
}

function normalizeVersionTag(version: string): string {
  return version.trim().replace(/^v/i, "");
}

export function readLastSeenReleaseNotesVersion(
  storage: ReleaseNotesStorageLike | undefined = getDefaultStorage(),
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RELEASE_NOTES_LAST_SEEN_VERSION_KEY);
    const trimmed = raw?.trim();
    return trimmed ? normalizeVersionTag(trimmed) : null;
  } catch {
    return null;
  }
}

export function writeLastSeenReleaseNotesVersion(
  version: string,
  storage: ReleaseNotesStorageLike | undefined = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(
      RELEASE_NOTES_LAST_SEEN_VERSION_KEY,
      normalizeVersionTag(version),
    );
  } catch {
    // Ignore restricted-storage errors; release notes remain accessible from menus.
  }
}

/**
 * Checks if other `serpent.` keys already exist in localStorage so an upgrade from
 * an older build without `lastSeenVersion` shows the changelog automatically, while
 * a brand-new installation or isolated E2E userData directory does not.
 */
export function hasPriorSerpentStorageState(
  storage: ReleaseNotesStorageLike | undefined = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (
        key !== null &&
        key !== RELEASE_NOTES_LAST_SEEN_VERSION_KEY &&
        key.startsWith("serpent.")
      ) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function isNewerReleaseVersion(
  currentVersion: string,
  previousVersion: string,
): boolean {
  const cleanCurrent = normalizeVersionTag(currentVersion);
  const cleanPrevious = normalizeVersionTag(previousVersion);
  if (!cleanCurrent || cleanCurrent === cleanPrevious) return false;

  const parsedCurrent = parseSemver(cleanCurrent);
  const parsedPrevious = parseSemver(cleanPrevious);
  if (parsedCurrent && parsedPrevious) {
    return compareSemver(parsedCurrent, parsedPrevious) > 0;
  }
  return true;
}

/**
 * Evaluates once on app startup whether the app upgraded since the last recorded
 * version, and persists the current version so the changelog auto-opens once per upgrade.
 */
export function consumeStartupReleaseNotesTrigger(
  currentVersion: string,
  storage: ReleaseNotesStorageLike | undefined = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  const cleanCurrent = normalizeVersionTag(currentVersion);
  if (!cleanCurrent) return false;

  const lastSeen = readLastSeenReleaseNotesVersion(storage);
  const upgraded =
    lastSeen !== null
      ? isNewerReleaseVersion(cleanCurrent, lastSeen)
      : hasPriorSerpentStorageState(storage);

  writeLastSeenReleaseNotesVersion(cleanCurrent, storage);
  return upgraded;
}
