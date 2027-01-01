import type { TagSummary } from "../shared/asset-types";

/** Removal excludes empty tags. Explicit assignment can include them. */
export interface TagAssignCandidateOptions {
  /** Include tags with zero assets. Used by the context-menu assign picker. */
  includeUnusedTags?: boolean;
}

/**
 * Tags that can be assigned: name matches the trimmed query (case-insensitive
 * substring) and not in `excludedTagIds` (e.g. tags already on the asset when
 * the caller knows them). Zero-use tags are excluded unless
 * `options.includeUnusedTags` is set.
 */
export function buildTagAssignCandidates(
  tags: TagSummary[],
  query: string,
  excludedTagIds: ReadonlySet<string>,
  options: TagAssignCandidateOptions = {},
): TagSummary[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  return tags
    .filter(
      (tag) =>
        (options.includeUnusedTags || tag.assetCount > 0) &&
        !excludedTagIds.has(tag.tagId),
    )
    .filter(
      (tag) =>
        !normalizedQuery ||
        tag.name.toLocaleLowerCase().includes(normalizedQuery),
    );
}

const NO_EXCLUSIONS: ReadonlySet<string> = new Set();

/**
 * Tags that can be removed: every non-zero-use tag matching the query. The
 * selection-level tag intersection is not available in the renderer, so
 * removing a tag an asset does not have stays a harmless no-op on the worker.
 */
export function buildTagRemoveCandidates(
  tags: TagSummary[],
  query: string,
): TagSummary[] {
  return buildTagAssignCandidates(tags, query, NO_EXCLUSIONS);
}
