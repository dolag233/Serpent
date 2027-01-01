import { expect, it } from 'vitest';
import { tagBrowseDefinition, resolveTagScope, tagBranchKey } from '../../src/renderer/tag-browse-definition';

it('navigates to the whole exact tag rather than combining existing discovery filters', () => {
  const name = 'forest, hills | "reference"';
  const result = tagBrowseDefinition(name, {
    filters: [{ field: 'format', values: ['mp4'], exclude: false },
      { field: 'tag', values: ['unrelated'], exclude: true, includeAi: false }],
    sort: { field: 'modified_at', order: 'desc' },
  });
  expect(result).toEqual({
    filters: [{ field: 'tag', values: [name], exclude: false, includeAi: true }],
    sort: { field: 'modified_at', order: 'desc' },
  });
  expect('search' in result).toBe(false);
});

it('distinguishes virtual paths, direct tags and recursive navigation after restoring a tab', () => {
  const tags = [{ tagId: 'child', name: '城市/上海' }];
  const scope = tagBranchKey('城市');
  expect(resolveTagScope(tags, scope)?.name).toBe('城市');
  expect(resolveTagScope(tags, tagBranchKey('城'))).toBeUndefined();
  expect(tagBrowseDefinition('城市', {}, scope).filters).toEqual([
    { field: 'tag', values: ['城市'], exclude: false, includeAi: true, includeDescendants: true },
  ]);
  expect(tagBrowseDefinition('城市', {}, 'actual').filters[0]).not.toHaveProperty('includeDescendants');
});
