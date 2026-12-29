import { linkedAssetDirectory, parentLinkedRelativePath, countLinkedDirectoryAssets, type LinkedDirectoryAssetCounts } from '../shared/linked-folder-tree';

/** Keyset pages bound both SQLite materialization and JS aggregation slices. */
export async function collectLinkedAssetPaths(
  readPage: (after: string | null, limit: number) => string[],
  checkpoint: () => Promise<void>,
): Promise<{ paths: string[]; counts: Map<string, LinkedDirectoryAssetCounts> }> {
  const paths: string[] = [];
  const counts = new Map<string, LinkedDirectoryAssetCounts>();
  const pageSize = 2_048;
  let after: string | null = null;
  for (;;) {
    const page = readPage(after, pageSize);
    for (const [directory, delta] of countLinkedDirectoryAssets(page)) {
      const count = counts.get(directory) ?? { direct: 0, recursive: 0 };
      count.direct += delta.direct;
      count.recursive += delta.recursive;
      counts.set(directory, count);
    }
    paths.push(...page);
    await checkpoint();
    if (page.length < pageSize) return { paths, counts };
    after = page.at(-1)!;
  }
}

/** Preserve the caller's order for the round-robin covers of pure folders. */
export function linkedChildrenByParent(paths: Iterable<string>): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const directory of paths) {
    const parent = parentLinkedRelativePath(directory);
    if (parent === null) continue;
    const list = children.get(parent);
    if (list) list.push(directory);
    else children.set(parent, [directory]);
  }
  return children;
}

/**
 * Rows arrive in path order. Each subtree needs at most four candidates,
 * including when one child supplies all four rounds. A mixed root uses only
 * its direct files, as opposed to a non-root card's subtree.
 */
export function indexLinkedCovers<T extends { relative_file_path: string }>(
  rows: readonly T[], idOf: (row: T) => string, covers = new Map<string, string[]>(),
) {
  for (const row of rows) {
    let directory = linkedAssetDirectory(row.relative_file_path);
    const id = idOf(row);
    do {
      const list = covers.get(directory);
      if (!list) covers.set(directory, [id]);
      else if (list.length < 4) list.push(id);
      directory = parentLinkedRelativePath(directory) ?? '';
    } while (directory);
  }
  return (directory: string, children: readonly string[]): string[] => {
    if (!children.length) return covers.get(directory)?.slice(0, 3) ?? [];
    const picked: string[] = [];
    for (let round = 0; round < 4; round++) {
      const before = picked.length;
      for (const child of children) {
        const id = covers.get(child)?.[round];
        if (id !== undefined) picked.push(id);
        if (picked.length === 4) return picked;
      }
      if (picked.length === before) break;
    }
    return picked;
  };
}
