import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';

/**
 * Safety net for Main-owned user files (`<userData>/*.json`).
 *
 * A settings store that cannot understand its file (corrupt JSON, a field
 * layout written by another Serpent version, a schema that moved on) falls
 * back to defaults so the app still starts. The next save would then replace
 * the file and the user's data would be gone for good. Every such fallback
 * calls {@link quarantineUnreadableUserFile} first: it keeps a copy next to
 * the original, so an update can never be the last thing that ever held the
 * user's settings.
 *
 * The copy is named after the content hash, so reading the same unreadable
 * file again is a no-op, and only the newest few distinct copies are kept.
 * The original is never moved or modified (an older build can still read it).
 * This function never throws.
 */

export const UNREADABLE_COPY_MARKER = '.unreadable-';
export const UNREADABLE_COPY_KEEP = 3;

export type QuarantineResult = {
  readonly path: string;
  /** False when an identical copy already existed (nothing was written). */
  readonly created: boolean;
};

/**
 * Some stores re-read their file on every call (for example once per key
 * press). Remember which exact file state was already handled so an unchanged
 * unreadable file costs one `stat`, not a read and a hash.
 */
const handledStates = new Map<string, { readonly signature: string; readonly path: string }>();

export function quarantineUnreadableUserFile(
  filename: string,
  onError?: (error: unknown) => void,
): QuarantineResult | undefined {
  try {
    if (!existsSync(filename)) return undefined;
    const stat = statSync(filename);
    const signature = `${stat.size}:${stat.mtimeMs}`;
    const handled = handledStates.get(filename);
    if (handled?.signature === signature) return { path: handled.path, created: false };

    const digest = createHash('sha256').update(readFileSync(filename)).digest('hex').slice(0, 12);
    const target = `${filename}${UNREADABLE_COPY_MARKER}${digest}`;
    if (existsSync(target)) {
      handledStates.set(filename, { signature, path: target });
      return { path: target, created: false };
    }
    copyFileSync(filename, target);
    pruneUnreadableCopies(filename, target);
    handledStates.set(filename, { signature, path: target });
    return { path: target, created: true };
  } catch (error) {
    onError?.(error);
    return undefined;
  }
}

export type UserJsonFileRead =
  | { readonly status: 'missing' }
  | { readonly status: 'ok'; readonly value: unknown }
  | { readonly status: 'unreadable' };

/**
 * Reads a user JSON file and tells the three cases apart, so a caller can fall
 * back to defaults without that fallback silently becoming the only copy:
 * a missing file is simply new, an unreadable one is copied aside first.
 */
export function readUserJsonFile(
  filename: string,
  onError?: (error: unknown) => void,
): UserJsonFileRead {
  let text: string;
  try {
    text = readFileSync(filename, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { status: 'missing' };
    // Cannot open it at all (permissions, a locked file): leave it untouched.
    onError?.(error);
    return { status: 'unreadable' };
  }
  try {
    return { status: 'ok', value: JSON.parse(text) as unknown };
  } catch {
    quarantineUnreadableUserFile(filename, onError);
    return { status: 'unreadable' };
  }
}

function pruneUnreadableCopies(filename: string, keepAlways: string): void {
  try {
    const directory = path.dirname(filename);
    const prefix = `${path.basename(filename)}${UNREADABLE_COPY_MARKER}`;
    const copies = readdirSync(directory)
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => {
        const full = path.join(directory, entry);
        return { full, modified: statSync(full).mtimeMs };
      })
      .sort((a, b) => b.modified - a.modified);
    for (const stale of copies.slice(UNREADABLE_COPY_KEEP)) {
      if (stale.full === keepAlways) continue;
      unlinkSync(stale.full);
    }
  } catch {
    // Pruning is housekeeping; a leftover extra copy is harmless.
  }
}
