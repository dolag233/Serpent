import type { FilterClause, SearchQuery, SortDefinition } from '../shared/asset-types';

/** A tag navigation replaces discovery filters and keeps the user's sort. */
export function tagBrowseDefinition(name: string, current: {
  search?: SearchQuery; filters?: FilterClause[]; sort?: SortDefinition;
}, id = ''): { filters: FilterClause[]; sort?: SortDefinition } {
  return {
    filters: [tagScopeFilter(name, id)],
    sort: current.sort,
  };
}

// A branch is a navigation scope, not a database tag. Never pass its key to writes.
const branchPrefix = 'tag-path:';
export const tagBranchKey = (path: string) => branchPrefix + path;
export function resolveTagScope(tags: readonly { name: string; tagId: string }[], id: string) {
  if (!id.startsWith(branchPrefix)) return tags.find(tag => tag.tagId === id);
  const name = id.slice(branchPrefix.length);
  return tags.some(tag => tag.name === name || tag.name.startsWith(name + '/'))
    ? { name, tagId: id } : undefined;
}
export function tagScopeFilter(name: string, id: string, includeAi = true): FilterClause {
  return { field: 'tag', values: [name], exclude: false, includeAi,
    ...(id.startsWith(branchPrefix) ? { includeDescendants: true } : {}) };
}
