export const MISSING_TEXTURE_NAME_LIMIT = 5;

export interface MissingTextureSummary {
  readonly names: readonly string[];
  readonly remainingCount: number;
}

export interface MissingTextureNoticeTranslation {
  readonly key:
    | 'viewer3d.notice.missingTexturesNamed'
    | 'viewer3d.notice.missingTexturesMore'
    | 'viewer3d.notice.missingTextures';
  readonly values: Readonly<Record<string, string>>;
}

/** Reduce loader references to the concrete filenames users can look for. */
export function summarizeMissingTextureNames(
  references: readonly string[],
): MissingTextureSummary {
  const names = Array.from(
    new Set(
      references
        .map((reference) => reference.trim().replaceAll('\\', '/'))
        .filter((reference) => reference.length > 0),
    ),
  )
    .map((reference) => reference.split('/').at(-1) ?? '')
    .filter((name) => name.length > 0);

  return {
    names: names.slice(0, MISSING_TEXTURE_NAME_LIMIT),
    remainingCount: Math.max(0, names.length - MISSING_TEXTURE_NAME_LIMIT),
  };
}

export function createMissingTextureNoticeTranslation(
  references: readonly string[],
  locale: string,
): MissingTextureNoticeTranslation {
  const summary = summarizeMissingTextureNames(references);
  if (summary.names.length === 0) {
    return {
      key: 'viewer3d.notice.missingTextures',
      values: { count: String(references.length) },
    };
  }

  const values = {
    names: summary.names.join(locale === 'zh-CN' ? '、' : ', '),
  };
  return summary.remainingCount > 0
    ? {
        key: 'viewer3d.notice.missingTexturesMore',
        values: {
          ...values,
          count: String(summary.remainingCount),
        },
      }
    : {
        key: 'viewer3d.notice.missingTexturesNamed',
        values,
      };
}
