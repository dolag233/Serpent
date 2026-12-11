export type CanvasTypeaheadChoice = {
  assetId: string;
  displayName: string;
};

export type CanvasTypeaheadState = {
  prefix: string;
  lastKey: string;
  lastKeyAt: number;
  matchIndex: number;
  matchCount: number;
  matchedAssetId: string | null;
};

export const EMPTY_CANVAS_TYPEAHEAD: CanvasTypeaheadState = {
  prefix: "",
  lastKey: "",
  lastKeyAt: 0,
  matchIndex: 0,
  matchCount: 0,
  matchedAssetId: null,
};

export type CanvasTypeaheadKeyResult = {
  state: CanvasTypeaheadState;
  handled: boolean;
};

/** Update the typed prefix before its full browse-scope matches resolve. */
export function advanceCanvasTypeaheadInput(
  previous: CanvasTypeaheadState,
  key: string,
  now: number,
  locale?: string,
  timeoutMs = 1_000,
): CanvasTypeaheadKeyResult {
  if (key === "Escape") return { state: EMPTY_CANVAS_TYPEAHEAD, handled: Boolean(previous.prefix) };
  if (Array.from(key).length !== 1) return { state: previous, handled: false };
  const sameCycleKey = previous.prefix !== ""
    && now - previous.lastKeyAt <= timeoutMs
    && key.toLocaleLowerCase(locale) === previous.lastKey.toLocaleLowerCase(locale)
    && previous.prefix.toLocaleLowerCase(locale).endsWith(key.toLocaleLowerCase(locale));
  const prefix = sameCycleKey ? previous.prefix :
    now - previous.lastKeyAt > timeoutMs ? key : `${previous.prefix}${key}`;
  return {
    handled: true,
    state: {
      prefix,
      lastKey: key,
      lastKeyAt: now,
      matchIndex: sameCycleKey && previous.matchCount > 0
        ? (previous.matchIndex + 1) % previous.matchCount
        : 0,
      matchCount: sameCycleKey ? previous.matchCount : 0,
      matchedAssetId: null,
    },
  };
}

export async function focusCanvasTypeaheadAsset(options: {
  canvas: HTMLElement | null;
  assetId: string;
  fetchScopeAssetIds: () => Promise<string[] | null>;
  ensureVisibleIndices: (indices: readonly number[]) => Promise<void>;
  shouldContinue?: () => boolean;
}): Promise<boolean> {
  const focusCard = () => {
    const card = options.canvas?.querySelector<HTMLElement>(
      `.asset-card[data-asset-id="${CSS.escape(options.assetId)}"]`,
    );
    if (!card) return false;
    card.focus();
    card.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  };
  if (options.shouldContinue?.() === false) return false;
  if (focusCard()) return true;
  const orderedIds = await options.fetchScopeAssetIds();
  if (options.shouldContinue?.() === false) return false;
  const index = orderedIds?.indexOf(options.assetId) ?? -1;
  if (index < 0) return false;
  await options.ensureVisibleIndices([index]);
  if (options.shouldContinue?.() === false) return false;
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve(focusCard()));
  });
}

/**
 * Reduce one canvas key into a filename-prefix match. Search/input controls,
 * IME composition, and modified shortcuts are filtered by the caller before
 * invoking this helper. Repeating the most recently typed character cycles
 * the current match set instead of extending the prefix.
 */
export function reduceCanvasTypeaheadKey(
  previous: CanvasTypeaheadState,
  key: string,
  choices: readonly CanvasTypeaheadChoice[],
  now: number,
  locale?: string,
  timeoutMs = 1_000,
): CanvasTypeaheadKeyResult {
  if (key === "Escape") return { state: EMPTY_CANVAS_TYPEAHEAD, handled: Boolean(previous.prefix) };
  if (Array.from(key).length !== 1) {
    return { state: previous, handled: false };
  }

  const sameCycleKey = previous.prefix !== ""
    && now - previous.lastKeyAt <= timeoutMs
    && key.toLocaleLowerCase(locale) === previous.lastKey.toLocaleLowerCase(locale)
    && previous.prefix.toLocaleLowerCase(locale).endsWith(key.toLocaleLowerCase(locale));
  const prefix = sameCycleKey ? previous.prefix :
    now - previous.lastKeyAt > timeoutMs ? key : `${previous.prefix}${key}`;
  const normalizedPrefix = prefix.normalize("NFKC").toLocaleLowerCase(locale);
  const matches = choices.filter((choice) =>
    choice.displayName.normalize("NFKC").toLocaleLowerCase(locale).startsWith(normalizedPrefix),
  );
  const matchIndex = matches.length === 0
    ? 0
    : sameCycleKey
      ? (previous.matchIndex + 1) % matches.length
      : 0;
  return {
    handled: true,
    state: {
      prefix,
      lastKey: key,
      lastKeyAt: now,
      matchIndex,
      matchCount: matches.length,
      matchedAssetId: matches[matchIndex]?.assetId ?? null,
    },
  };
}
