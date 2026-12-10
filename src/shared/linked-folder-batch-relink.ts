import type { LinkedFolderSummary } from './asset-types';

export interface OfflineLinkedFolderItem {
  readonly folderId: string;
  readonly displayName: string;
  readonly absoluteRootPath: string;
}

export interface BatchLinkedFolderRemapCandidate {
  readonly folderId: string;
  readonly displayName: string;
  readonly oldPath: string;
  readonly candidatePath: string;
}

export interface BatchLinkedFolderPreviewItem extends BatchLinkedFolderRemapCandidate {
  readonly matched: boolean;
}

export interface BatchLinkedFolderPreviewResult {
  readonly cancelled: boolean;
  readonly newBaseDir: string | null;
  readonly items: readonly BatchLinkedFolderPreviewItem[];
  readonly matchedCount: number;
  readonly unmatchedCount: number;
}

export interface BatchLinkedFolderApplyResult {
  readonly relinkedFolders: readonly LinkedFolderSummary[];
  readonly relinkedCount: number;
  readonly failedCount: number;
}

/**
 * Split a POSIX, Windows drive, or UNC path into its root prefix and normalized
 * directory segments without relying on host OS `path` semantics (so a Windows
 * NAS path stored in a synced library can still be analyzed on macOS/Linux and
 * vice versa).
 */
function parsePortablePath(rawPath: string): {
  root: string;
  segments: string[];
  separator: '/' | '\\';
  caseInsensitive: boolean;
} {
  const trimmed = rawPath.trim();
  const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(trimmed);
  const isUnc = /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(trimmed);
  const separator: '/' | '\\' =
    isWindowsDrive || isUnc || (trimmed.includes('\\') && !trimmed.includes('/'))
      ? '\\'
      : '/';

  if (isUnc) {
    const normalized = trimmed.replace(/\//g, '\\');
    const parts = normalized.slice(2).split('\\').filter(Boolean);
    const server = parts[0] ?? '';
    const share = parts[1] ?? '';
    return {
      root: `\\\\${server}\\${share}`,
      segments: parts.slice(2),
      separator: '\\',
      caseInsensitive: true,
    };
  }

  if (isWindowsDrive) {
    const drive = trimmed.slice(0, 2);
    const rest = trimmed.slice(2).replace(/\//g, '\\');
    return {
      root: `${drive}\\`,
      segments: rest.split('\\').filter(Boolean),
      separator: '\\',
      caseInsensitive: true,
    };
  }

  const normalized = trimmed.replace(/\\/g, '/');
  const hasLeadingSlash = normalized.startsWith('/');
  return {
    root: hasLeadingSlash ? '/' : '',
    segments: normalized.split('/').filter(Boolean),
    separator: '/',
    caseInsensitive: false,
  };
}

function joinPortablePath(
  baseDir: string,
  relativeSegments: readonly string[],
): string {
  const parsed = parsePortablePath(baseDir);
  const allSegments = [...parsed.segments, ...relativeSegments];
  if (parsed.root === '') {
    return allSegments.join(parsed.separator);
  }
  if (parsed.root === '/' || parsed.root.endsWith('\\')) {
    return `${parsed.root}${allSegments.join(parsed.separator)}`;
  }
  // UNC root like `\\server\share`
  return allSegments.length > 0
    ? `${parsed.root}${parsed.separator}${allSegments.join(parsed.separator)}`
    : parsed.root;
}

/**
 * Extracts top-level offline linked folders from the full linked folder list
 * (excluding virtual subdirectories which have non-empty `relativePath`).
 */
export function extractOfflineLinkedRoots(
  folders: readonly LinkedFolderSummary[],
): OfflineLinkedFolderItem[] {
  return folders
    .filter(
      (folder) =>
        folder.status === 'offline' &&
        (!folder.relativePath || folder.relativePath === ''),
    )
    .map((folder) => ({
      folderId: folder.folderId,
      displayName: folder.displayName,
      absoluteRootPath: folder.absoluteRootPath,
    }));
}

/**
 * Finds the longest shared directory prefix across 2+ offline linked folder
 * paths (excluding each folder's own leaf segment so the prefix is always a
 * parent directory that can be replaced with a newly picked base directory).
 * Returns `null` when paths have no shared parent prefix beyond bare root.
 */
export function findCommonRootPrefix(paths: readonly string[]): string | null {
  if (paths.length < 2) return null;
  const parsedList = paths.map(parsePortablePath);
  const first = parsedList[0]!;
  const rootMatch = (a: string, b: string, ci: boolean) =>
    ci ? a.toLowerCase() === b.toLowerCase() : a === b;

  for (const parsed of parsedList.slice(1)) {
    if (!rootMatch(first.root, parsed.root, first.caseInsensitive || parsed.caseInsensitive)) {
      return null;
    }
  }

  // Only consider parent directory segments (drop each folder's leaf name).
  const parentLists = parsedList.map((p) => p.segments.slice(0, -1));
  const minLen = Math.min(...parentLists.map((segs) => segs.length));
  const ci = parsedList.some((p) => p.caseInsensitive);
  const common: string[] = [];

  for (let i = 0; i < minLen; i += 1) {
    const candidate = parentLists[0]![i]!;
    const allMatch = parentLists.every((segs) =>
      ci ? segs[i]!.toLowerCase() === candidate.toLowerCase() : segs[i] === candidate,
    );
    if (!allMatch) break;
    common.push(candidate);
  }

  if (common.length === 0) {
    // If UNC share root (`\\server\share`) is shared, that itself is meaningful.
    if (first.root.startsWith('\\\\')) {
      return first.root;
    }
    return null;
  }

  return joinPortablePath(first.root, common);
}

/**
 * Computes the candidate remapped absolute path for each offline linked folder
 * when relocating from `oldPrefix` (or individual leaf basenames) to `newBaseDir`.
 */
export function computeBatchRemapCandidates(
  folders: readonly OfflineLinkedFolderItem[],
  oldPrefix: string | null,
  newBaseDir: string,
): BatchLinkedFolderRemapCandidate[] {
  const parsedPrefix = oldPrefix ? parsePortablePath(oldPrefix) : null;

  return folders.map((folder) => {
    const parsedOld = parsePortablePath(folder.absoluteRootPath);
    let relativeSegments: string[] | null = null;

    if (parsedPrefix) {
      const ci = parsedOld.caseInsensitive || parsedPrefix.caseInsensitive;
      const rootsEqual = ci
        ? parsedOld.root.toLowerCase() === parsedPrefix.root.toLowerCase()
        : parsedOld.root === parsedPrefix.root;
      if (
        rootsEqual &&
        parsedOld.segments.length > parsedPrefix.segments.length
      ) {
        const prefixMatches = parsedPrefix.segments.every((seg, idx) =>
          ci
            ? parsedOld.segments[idx]!.toLowerCase() === seg.toLowerCase()
            : parsedOld.segments[idx] === seg,
        );
        if (prefixMatches) {
          relativeSegments = parsedOld.segments.slice(parsedPrefix.segments.length);
        }
      }
    }

    const hasUnsafeSegment = (segs: readonly string[]) =>
      segs.some(
        (seg) =>
          seg === '' ||
          seg === '.' ||
          seg === '..' ||
          seg.includes('/') ||
          seg.includes('\\'),
      );

    if (
      parsedOld.segments.includes('..') ||
      (relativeSegments && hasUnsafeSegment(relativeSegments))
    ) {
      relativeSegments = [];
    } else if (!relativeSegments || relativeSegments.length === 0) {
      const fallbackLeaf =
        parsedOld.segments[parsedOld.segments.length - 1] ??
        folder.displayName.trim();
      relativeSegments =
        fallbackLeaf && !hasUnsafeSegment([fallbackLeaf]) ? [fallbackLeaf] : [];
    }

    const candidatePath =
      relativeSegments.length > 0
        ? joinPortablePath(newBaseDir, relativeSegments)
        : newBaseDir;

    return {
      folderId: folder.folderId,
      displayName: folder.displayName,
      oldPath: folder.absoluteRootPath,
      candidatePath,
    };
  });
}

/**
 * Returns true if `candidatePath` is strictly nested inside `baseDir` (same
 * root, strictly deeper segment depth, and no `.` / `..` traversal segments).
 */
export function isPathStrictlyInsideBase(
  baseDir: string,
  candidatePath: string,
): boolean {
  const base = parsePortablePath(baseDir);
  const cand = parsePortablePath(candidatePath);
  if (
    cand.segments.some((seg) => seg === '' || seg === '.' || seg === '..') ||
    base.segments.some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    return false;
  }
  const ci = base.caseInsensitive || cand.caseInsensitive;
  const rootsEqual = ci
    ? base.root.toLowerCase() === cand.root.toLowerCase()
    : base.root === cand.root;
  if (!rootsEqual || cand.segments.length <= base.segments.length) {
    return false;
  }
  return base.segments.every((seg, idx) =>
    ci
      ? cand.segments[idx]!.toLowerCase() === seg.toLowerCase()
      : cand.segments[idx] === seg,
  );
}
