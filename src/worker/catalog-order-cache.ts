import { assetFilenameSortKey } from '../shared/asset-name-sort';

export interface MinimalPathRow {
  asset_id: string;
  relative_file_path: string;
}

interface KeyedPathItem {
  readonly id: string;
  readonly path: string;
  readonly key: string;
}

const MAX_SORT_KEY_CACHE_ENTRIES = 300_000;
const MAX_ORDERED_SCOPE_SNAPSHOTS = 8;

interface OrderedScopeEntry {
  readonly sequence: number;
  readonly assetIds: readonly string[];
}

function compareKeyedAsc(left: KeyedPathItem, right: KeyedPathItem): number {
  if (left.key !== right.key) {
    return left.key < right.key ? -1 : 1;
  }
  if (left.path !== right.path) {
    return left.path < right.path ? -1 : 1;
  }
  if (left.id !== right.id) {
    return left.id < right.id ? -1 : 1;
  }
  return 0;
}

function compareKeyedDesc(left: KeyedPathItem, right: KeyedPathItem): number {
  if (left.key !== right.key) {
    return left.key < right.key ? 1 : -1;
  }
  if (left.path !== right.path) {
    return left.path < right.path ? 1 : -1;
  }
  if (left.id !== right.id) {
    // Tie-breaker on asset_id is ALWAYS ASC in buildCatalogSortOrder
    return left.id < right.id ? -1 : 1;
  }
  return 0;
}

/**
 * Per-library in-memory natural-sort key memo and ordered-scope ID cache.
 *
 * Uses V8 Torque `Array.prototype.sort` on monomorphic `{ id, path, key }`
 * records rather than `Int32Array.prototype.sort`, avoiding TypedArray C++
 * comparator trampolines across 1.7M comparisons at 100k scale.
 */
export class CatalogOrderCache {
  readonly #sortKeyByPath = new Map<string, string>();
  readonly #orderedScopes = new Map<string, OrderedScopeEntry>();

  sortKeyForPath(relativeFilePath: string): string {
    let cached = this.#sortKeyByPath.get(relativeFilePath);
    if (cached !== undefined) return cached;
    cached = assetFilenameSortKey(relativeFilePath);
    if (this.#sortKeyByPath.size >= MAX_SORT_KEY_CACHE_ENTRIES) {
      let toDelete = Math.floor(MAX_SORT_KEY_CACHE_ENTRIES * 0.1);
      for (const oldestKey of this.#sortKeyByPath.keys()) {
        this.#sortKeyByPath.delete(oldestKey);
        toDelete -= 1;
        if (toDelete <= 0) break;
      }
    }
    this.#sortKeyByPath.set(relativeFilePath, cached);
    return cached;
  }

  getOrderedAssetIds(scopeKey: string, sequence: number): readonly string[] | undefined {
    const entry = this.#orderedScopes.get(scopeKey);
    if (!entry) return undefined;
    if (entry.sequence !== sequence) {
      this.#orderedScopes.delete(scopeKey);
      return undefined;
    }
    this.#orderedScopes.delete(scopeKey);
    this.#orderedScopes.set(scopeKey, entry);
    return entry.assetIds;
  }

  setOrderedAssetIds(scopeKey: string, sequence: number, assetIds: readonly string[]): void {
    this.#orderedScopes.delete(scopeKey);
    this.#orderedScopes.set(scopeKey, { sequence, assetIds });
    while (this.#orderedScopes.size > MAX_ORDERED_SCOPE_SNAPSHOTS) {
      const oldest = this.#orderedScopes.keys().next().value;
      if (oldest === undefined) break;
      this.#orderedScopes.delete(oldest);
    }
  }

  /**
   * Promote cached active-scope ordered ID snapshots across a pure asset-removal
   * transition (`previousSequence -> nextSequence`) where no surviving active
   * asset's sort key, path, visibility, or sequence membership changed.
   *
   * Eliminates a 100k SQLite scan + 1.7M string comparisons on post-delete browse
   * reloads (Serpent-x710: 92ms -> <1ms).
   */
  applyPureAssetRemovals(
    previousSequence: number,
    nextSequence: number,
    removedAssetIds: ReadonlySet<string>,
  ): void {
    if (removedAssetIds.size === 0 || previousSequence === nextSequence) return;
    for (const [scopeKey, entry] of [...this.#orderedScopes.entries()]) {
      // Only promote active browse-fenced scopes (`["browse", ...]`), never trash scopes.
      if (entry.sequence !== previousSequence || !scopeKey.startsWith('["browse",') || scopeKey.includes('deleted_at IS NOT NULL')) {
        this.#orderedScopes.delete(scopeKey);
        continue;
      }
      const filtered = entry.assetIds.filter((id) => !removedAssetIds.has(id));
      this.#orderedScopes.set(scopeKey, {
        sequence: nextSequence,
        assetIds: filtered,
      });
    }
  }

  sortMinimalPathRowsByName(
    rows: readonly MinimalPathRow[],
    direction: 'asc' | 'desc',
  ): string[] {
    const count = rows.length;
    if (count === 0) return [];
    if (count === 1) return [rows[0]!.asset_id];

    const keyed = new Array<KeyedPathItem>(count);
    for (let i = 0; i < count; i += 1) {
      const row = rows[i]!;
      keyed[i] = {
        id: row.asset_id,
        path: row.relative_file_path,
        key: this.sortKeyForPath(row.relative_file_path),
      };
    }

    keyed.sort(direction === 'desc' ? compareKeyedDesc : compareKeyedAsc);

    const orderedIds = new Array<string>(count);
    for (let i = 0; i < count; i += 1) {
      orderedIds[i] = keyed[i]!.id;
    }
    return orderedIds;
  }

  clear(): void {
    this.#orderedScopes.clear();
    this.#sortKeyByPath.clear();
  }
}
