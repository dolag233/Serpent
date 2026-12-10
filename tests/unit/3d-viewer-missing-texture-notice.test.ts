import { describe, expect, it } from 'vitest';

import {
  MISSING_TEXTURE_NAME_LIMIT,
  createMissingTextureNoticeTranslation,
  summarizeMissingTextureNames,
} from '../../src/renderer/3d-viewer/missing-texture-notice';

describe('missing texture notice names', () => {
  it('lists concrete filenames rather than companion paths', () => {
    expect(
      summarizeMissingTextureNames([
        'materials/brick/base-color.png',
        'materials/brick/normal.tga',
      ]),
    ).toEqual({
      names: ['base-color.png', 'normal.tga'],
      remainingCount: 0,
    });
  });

  it('shows the first five names and counts the rest', () => {
    const summary = summarizeMissingTextureNames([
      'one.png',
      'two.png',
      'three.png',
      'four.png',
      'five.png',
      'six.png',
      'seven.png',
    ]);

    expect(MISSING_TEXTURE_NAME_LIMIT).toBe(5);
    expect(summary).toEqual({
      names: ['one.png', 'two.png', 'three.png', 'four.png', 'five.png'],
      remainingCount: 2,
    });
  });

  it('does not count empty or repeated references as additional missing textures', () => {
    expect(
      summarizeMissingTextureNames([
        'folder/albedo.png',
        'folder/albedo.png',
        'folder/',
        '',
      ]),
    ).toEqual({ names: ['albedo.png'], remainingCount: 0 });
  });

  it('builds a localized translation with the complete short list', () => {
    expect(
      createMissingTextureNoticeTranslation(
        ['maps/albedo.png', 'maps/normal.png'],
        'en',
      ),
    ).toEqual({
      key: 'viewer3d.notice.missingTexturesNamed',
      values: { names: 'albedo.png, normal.png' },
    });
  });

  it('counts the omitted names in the localized long-list translation', () => {
    expect(
      createMissingTextureNoticeTranslation(
        ['one.png', 'two.png', 'three.png', 'four.png', 'five.png', 'six.png', 'seven.png'],
        'zh-CN',
      ),
    ).toEqual({
      key: 'viewer3d.notice.missingTexturesMore',
      values: { names: 'one.png、two.png、three.png、four.png、five.png', count: '2' },
    });
  });

  it('retains the count-only fallback when no usable filename is available', () => {
    expect(createMissingTextureNoticeTranslation(['folder/'], 'en')).toEqual({
      key: 'viewer3d.notice.missingTextures',
      values: { count: '1' },
    });
  });
});
