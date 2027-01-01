import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { Icon, type IconName } from "./Icons";
import { useEscapeLayer } from "./escape-layer-stack";
import { Select } from "./ui/primitives";
import { FilterTagPicker } from "./FilterTagPicker";
import { FilterPresetChips } from "./FilterPresetChips";
import {
  ASPECT_RATIO_PRESETS,
  BROWSE_SIZE_PRESETS,
  ORIENTATION_PRESETS,
  aspectRatioPresetRange,
  togglePresetRange,
  togglePresetRanges,
  type RangeStrings,
} from "./filter-presets";
import {
  applyDimensionSelectionClick,
  formatGroupSelectionState,
  formatTokensHas,
  resolveTagFilterSets,
  toggleFormatGroup,
  toggleFormatToken,
} from "./dimension-filter-selection";
import {
  FORMAT_FILTER_GROUPS,
  OTHER_FORMAT_EXTENSIONS,
  FORMAT_TEXT_TOKEN,
  FORMAT_UNKNOWN_TOKEN,
} from "./format-filter-presets";
import { FORMAT_LIVE_PHOTO_TOKEN, FORMAT_SPRITE_TOKEN } from "../shared/text-media";
import { DimensionEnableToggle } from "./dimension-enable-toggle";
import {
  loadTagFilterRecency,
  saveTagFilterRecency,
  withTagFilterUsed,
  type TagFilterRecency,
} from "./tag-filter-recency";
import {
  buildActiveFilterChips,
  type ClearableFilterId,
  type DiscoveryFilterSnapshot,
} from "./active-discovery-filters";
import { ColorFilterPopover } from "./ColorFilterPopover";
import type { ColorFilterPreferences } from "./color-filter-preferences";
import { AssetDateFilterPopover } from "./AssetDateFilterPopover";
import type { AssetDateFilterValue } from "./asset-date-filter";
import {
  parseColorFilterValues,
} from "../shared/color-filter-presets";
import { TechnicalRangeFilter } from "./TechnicalRangeFilter";
import { SortModeControl, type SearchSortFieldOption } from "./SortModeControl";
import { useT } from "./i18n";
import type { PluginFormatFilterOption } from "./plugin-format-filters";
import type { TagSummary } from "../shared/asset-types";
import type { SortDefinition } from "../shared/asset-types";
import { PortaledPopover } from "./PortaledPopover";
import {
  attachCompositionLock,
  shouldHoldDismissForIme,
} from "./ime-safe-dismiss";

export type DimensionId =
  | "color"
  | "tags"
  | "shape"
  | "size"
  | "time"
  | "rating"
  | "format"
  | "more";

type RangeState = { min: string; max: string; exclude: boolean };

/** Bundled "more" popover fields toggled together by REQ-FILTER-021. */
type MoreFilterState = {
  favoriteFilter: "any" | "yes" | "no";
  sourceUrlFilter: "any" | "yes" | "no";
  availabilityFilter: "any" | "available" | "missing";
  excludeAvailabilityFilter: boolean;
  widthRange: RangeState;
  heightRange: RangeState;
  durationRange: RangeState;
};

const HOVER_OPEN_DELAY_MS = 500;
const HOVER_CLOSE_DELAY_MS = 150;
const EMPTY_RANGE: RangeState = { min: "", max: "", exclude: false };

export type DimensionFilterBarProps = {
  disabled?: boolean;
  /**
   * Serpent-0rk: highest-layer modal is open — do not open hover popovers or
   * accept pointer interaction even if buttons are not `disabled`.
   */
  interactionsLocked?: boolean;
  tags: TagSummary[];
  snapshot: DiscoveryFilterSnapshot;
  colorFilter: string;
  setColorFilter: (value: string) => void;
  excludeColorFilter: boolean;
  setExcludeColorFilter: (value: boolean) => void;
  colorSimilarity: number;
  setColorSimilarity: (value: number) => void;
  colorFilterPrefs: ColorFilterPreferences;
  onColorFilterPrefsChange: (prefs: ColorFilterPreferences) => void;
  formatFilter: string;
  setFormatFilter: (value: string) => void;
  excludeFormatFilter: boolean;
  setExcludeFormatFilter: (value: boolean) => void;
  pluginFormatFilters?: readonly PluginFormatFilterOption[];
  tagFilter: string;
  tagFilterExpression?: string;
  tagFilterLastValidExpression?: string;
  setTagFilterExpression?: (value: string) => void;
  tagFilterMode?: "selection" | "expression";
  setTagFilterMode?: (value: "selection" | "expression") => void;
  tagFilterMatch?: "any" | "all";
  setTagFilterMatch?: (value: "any" | "all") => void;
  setTagFilter: (value: string) => void;
  excludeTagFilter: boolean;
  setExcludeTagFilter: (value: boolean) => void;
  excludedTagFilter: string;
  setExcludedTagFilter: (value: string) => void;
  includeAiTag: boolean;
  setIncludeAiTag: (value: boolean) => void;
  onTagNamesChange: (names: string[]) => void;
  ratingFilter: string;
  setRatingFilter: (value: string) => void;
  excludeRatingFilter: boolean;
  setExcludeRatingFilter: (value: boolean) => void;
  includeAiRating: boolean;
  setIncludeAiRating: (value: boolean) => void;
  favoriteFilter: "any" | "yes" | "no";
  setFavoriteFilter: (value: "any" | "yes" | "no") => void;
  sourceUrlFilter: "any" | "yes" | "no";
  setSourceUrlFilter: (value: "any" | "yes" | "no") => void;
  availabilityFilter: "any" | "available" | "missing";
  setAvailabilityFilter: (value: "any" | "available" | "missing") => void;
  excludeAvailabilityFilter: boolean;
  setExcludeAvailabilityFilter: (value: boolean) => void;
  aspectRatioRange: RangeState;
  setAspectRatioRange: Dispatch<SetStateAction<RangeState>>;
  /** Selected shape/aspect ranges (OR). Empty → use aspectRatioRange alone. */
  aspectRatioRanges: readonly RangeStrings[];
  setAspectRatioRanges: Dispatch<SetStateAction<RangeStrings[]>>;
  longEdgeRange: RangeState;
  setLongEdgeRange: Dispatch<SetStateAction<RangeState>>;
  widthRange: RangeState;
  setWidthRange: Dispatch<SetStateAction<RangeState>>;
  heightRange: RangeState;
  setHeightRange: Dispatch<SetStateAction<RangeState>>;
  durationRange: RangeState;
  setDurationRange: Dispatch<SetStateAction<RangeState>>;
  dateFilter?: AssetDateFilterValue | null;
  setDateFilter?: (value: AssetDateFilterValue | null) => void;
  allowRelevance?: boolean;
  sortField: SearchSortFieldOption;
  setSortField: (value: SearchSortFieldOption) => void;
  sortOrder: SortDefinition["order"];
  setSortOrder: (value: SortDefinition["order"]) => void;
  shuffleActive?: boolean;
  onSelectFirst?: (count: number) => void;
  onShuffle?: () => void;
  onClearFilter: (id: ClearableFilterId) => void;
};

/** Category checkbox with native indeterminate for partial format selection. */
function FormatGroupCheckbox({
  checked,
  indeterminate,
  disabled,
  label,
  onToggle,
}: {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  label: string;
  onToggle: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);
  return (
    <label className="format-filter-group-check">
      <input
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
        ref={inputRef}
        type="checkbox"
      />
      <span>{label}</span>
    </label>
  );
}

function DimensionButton({
  icon,
  label,
  active,
  open,
  excluding,
  disabled,
  onClick,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  open?: boolean;
  /** REQ-FILTER-024 / Serpent-jfi: exclude mode uses --filter-exclude (muted in dark). */
  excluding?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-expanded={open || undefined}
      aria-pressed={active === undefined ? undefined : active}
      data-hover-tip={label}
      className={`dimension-filter-btn${active ? " is-active" : ""}${open ? " is-open" : ""}${excluding ? " is-excluding" : ""}`}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      <Icon name={icon} size={14} />
      <span className="dimension-filter-btn-label">{label}</span>
    </button>
  );
}

export function DimensionFilterBar(props: DimensionFilterBarProps) {
  const t = useT();
  const {
    disabled,
    interactionsLocked = false,
    tags,
    snapshot,
    colorFilter,
    setColorFilter,
    excludeColorFilter,
    setExcludeColorFilter,
    colorSimilarity,
    setColorSimilarity,
    colorFilterPrefs,
    onColorFilterPrefsChange,
    formatFilter,
    setFormatFilter,
    excludeFormatFilter,
    setExcludeFormatFilter,
    pluginFormatFilters = [],
    tagFilter,
    tagFilterExpression = "",
    tagFilterLastValidExpression = "",
    setTagFilterExpression,
    tagFilterMode = "expression",
    setTagFilterMode,
    tagFilterMatch = "any",
    setTagFilterMatch,
    excludeTagFilter,
    setExcludeTagFilter,
    excludedTagFilter,
    setExcludedTagFilter,
    includeAiTag,
    setIncludeAiTag,
    onTagNamesChange,
    ratingFilter,
    setRatingFilter,
    excludeRatingFilter,
    setExcludeRatingFilter,
    includeAiRating,
    setIncludeAiRating,
    favoriteFilter,
    setFavoriteFilter,
    sourceUrlFilter,
    setSourceUrlFilter,
    availabilityFilter,
    setAvailabilityFilter,
    excludeAvailabilityFilter,
    setExcludeAvailabilityFilter,
    aspectRatioRange,
    setAspectRatioRange,
    aspectRatioRanges,
    setAspectRatioRanges,
    longEdgeRange,
    setLongEdgeRange,
    widthRange,
    setWidthRange,
    heightRange,
    setHeightRange,
    durationRange,
    setDurationRange,
    dateFilter,
    setDateFilter,
    allowRelevance = false,
    sortField,
    setSortField,
    sortOrder,
    setSortOrder,
    shuffleActive = false,
    onSelectFirst,
    onShuffle,
    onClearFilter,
  } = props;

  const [openDimension, setOpenDimension] = useState<DimensionId | "first" | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLDivElement>(null);
  const colorDimRef = useRef<HTMLDivElement>(null);
  const tagsDimRef = useRef<HTMLDivElement>(null);
  const shapeDimRef = useRef<HTMLDivElement>(null);
  const sizeDimRef = useRef<HTMLDivElement>(null);
  const timeDimRef = useRef<HTMLDivElement>(null);
  const ratingDimRef = useRef<HTMLDivElement>(null);
  const formatDimRef = useRef<HTMLDivElement>(null);
  const moreDimRef = useRef<HTMLDivElement>(null);

  // REQ-FILTER-020: remembers tag names recently applied through this
  // picker so its default (empty-query) view can surface a "recent" section
  // alongside the complete tag set. See tag-filter-recency.ts.
  const [tagRecency, setTagRecency] = useState<TagFilterRecency>(() =>
    loadTagFilterRecency(),
  );
  const compositionRef = useRef<ReturnType<typeof attachCompositionLock> | null>(null);

  useEscapeLayer(openDimension !== null, "popover", (event) => {
    if (shouldHoldDismissForIme({ composing: compositionRef.current?.isActive() ?? false, keyEvent: event })) {
      return;
    }
    setOpenDimension(null);
  });

  useEffect(() => {
    if (!openDimension) return;
    const composition = attachCompositionLock();
    compositionRef.current = composition;
    const onMouseDown = (event: MouseEvent) => {
      if (composition.isActive()) return;
      const root = rootRef.current;
      if (!root || !(event.target instanceof Element)) return;
      // Portaled popovers live under document.body (MENU-015), so outside-click
      // must treat both the bar and `[data-dimension-filter-popover]` as inside.
      if (root.contains(event.target)) return;
      if (event.target.closest("[data-dimension-filter-popover]")) return;
      setOpenDimension(null);
    };
    document.addEventListener("mousedown", onMouseDown, true);
    return () => {
      composition.dispose();
      compositionRef.current = null;
      document.removeEventListener("mousedown", onMouseDown, true);
    };
  }, [openDimension]);

  // REQ-FILTER-021: hovering (or keyboard-focusing) a dimension opens its
  // settings popover, independently of the click toggle below. Pointer hover
  // waits briefly before opening so moving across the toolbar does not create
  // a popover on every dimension. Listening at
  // the bar root and matching `[data-dimension]` ancestors (rather than
  // binding per-dimension React handlers that would read a ref during
  // render) keeps this entirely inside an effect, mirroring the existing
  // outside-click-close effect above and hover-tip.tsx's document-listener
  // pattern. A short close delay absorbs the gap between a button and its
  // popover (rendered a few pixels below it) so moving the pointer from one
  // into the other doesn't flicker-close. Portaled popovers sit under body
  // (MENU-015), so pointer/focus leave also treats
  // `[data-dimension-filter-popover]` as still inside the filter chrome.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || disabled || interactionsLocked) {
      setOpenDimension(null);
      return;
    }

    const composition = attachCompositionLock();
    let openTimer: ReturnType<typeof setTimeout> | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    const clearOpenTimer = () => {
      if (openTimer !== null) {
        clearTimeout(openTimer);
        openTimer = null;
      }
    };
    const clearCloseTimer = () => {
      if (closeTimer !== null) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
    };
    const openForDimensionOf = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return;
      const dim = target.closest<HTMLElement>("[data-dimension]");
      const id = dim?.dataset.dimension as DimensionId | undefined;
      if (!id) return;
      clearOpenTimer();
      clearCloseTimer();
      setOpenDimension(id);
    };
    const scheduleOpenForDimensionOf = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return;
      const dim = target.closest<HTMLElement>("[data-dimension]");
      const id = dim?.dataset.dimension as DimensionId | undefined;
      if (!id) return;
      clearOpenTimer();
      clearCloseTimer();
      openTimer = setTimeout(() => {
        openTimer = null;
        setOpenDimension(id);
      }, HOVER_OPEN_DELAY_MS);
    };
    const isFilterChrome = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      return (
        root.contains(target) ||
        target.closest("[data-dimension-filter-popover]") !== null
      );
    };
    const scheduleClose = () => {
      clearCloseTimer();
      closeTimer = setTimeout(() => setOpenDimension(null), HOVER_CLOSE_DELAY_MS);
    };

    const onPointerOver = (event: PointerEvent) => {
      if (!isFilterChrome(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[data-dimension-filter-popover]")) {
        clearOpenTimer();
        clearCloseTimer();
        return;
      }
      scheduleOpenForDimensionOf(event.target);
      clearCloseTimer();
    };
    const onPointerOut = (event: PointerEvent) => {
      if (!isFilterChrome(event.target)) return;
      if (isFilterChrome(event.relatedTarget)) return;
      if (document.activeElement?.closest("[data-select-first]")) return;
      if (
        event.buttons !== 0 &&
        event.target instanceof Element &&
        event.target.closest("[data-color-add-draft]")
      ) {
        return;
      }
      // Leaving the filter chrome invalidates any delayed open, including
      // pointer transitions whose relatedTarget is outside the document.
      // Otherwise the close timer can run first and the stale open timer can
      // reopen the popover a moment later.
      clearOpenTimer();
      // IME candidate HWND is not in-document; relatedTarget is null.
      if (composition.isActive() || event.relatedTarget === null) return;
      scheduleClose();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!isFilterChrome(event.target)) return;
      openForDimensionOf(event.target);
      clearCloseTimer();
    };
    const onFocusOut = (event: FocusEvent) => {
      if (!isFilterChrome(event.target)) return;
      if (isFilterChrome(event.relatedTarget)) return;
      if (
        shouldHoldDismissForIme({
          composing: composition.isActive(),
          focusEvent: event,
        })
      ) {
        return;
      }
      scheduleClose();
    };

    // Document-level: portaled popovers are outside `root`, so root-only
    // pointerout never sees the leave-from-popover case.
    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      composition.dispose();
      clearOpenTimer();
      clearCloseTimer();
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [disabled, interactionsLocked]);

  // REQ-FILTER-021: one remembered-value toggle per dimension. Clicking a
  // dimension button clears its live filter value (remembering it) when
  // active, or restores the remembered value when inactive; see
  // dimension-enable-toggle.ts.
  const colorToggleRef = useRef(
    new DimensionEnableToggle<{ colorFilter: string; exclude: boolean }>(),
  );
  const tagsToggleRef = useRef(
    new DimensionEnableToggle<{ includes: string[]; excludes: string[]; expression: string }>(),
  );
  const shapeToggleRef = useRef(
    new DimensionEnableToggle<{
      range: RangeState;
      presets: RangeStrings[];
    }>(),
  );
  const ratingToggleRef = useRef(
    new DimensionEnableToggle<{ ratingFilter: string; exclude: boolean }>(),
  );
  const formatToggleRef = useRef(
    new DimensionEnableToggle<{ formatFilter: string; exclude: boolean }>(),
  );
  const moreToggleRef = useRef(new DimensionEnableToggle<MoreFilterState>());
  const sizeToggleRef = useRef(new DimensionEnableToggle<RangeState>());
  const timeToggleRef = useRef(new DimensionEnableToggle<AssetDateFilterValue | null>());

  const customFormatLabels: Record<string, string> = {};
  for (const option of pluginFormatFilters) {
    if (option.extensions.length === 1) {
      customFormatLabels[option.extensions[0]!] = option.label;
    }
  }
  customFormatLabels[FORMAT_SPRITE_TOKEN] = t("filter.formatSprite");
  customFormatLabels[FORMAT_LIVE_PHOTO_TOKEN] = t("filter.formatLivePhoto");
  const chips = buildActiveFilterChips({ ...snapshot, dateFilter: dateFilter ?? null }, {
    textFormatLabel: t("filter.formatText"),
    unknownFormatLabel: t("filter.formatUnrecognized"),
    customFormatLabels,
    sizePresetLabels: {
      smaller: t("filter.sizePresetSmaller"),
      "1k": t("filter.sizePreset1k"),
      "2k": t("filter.sizePreset2k"),
      "4k": t("filter.sizePreset4k"),
      larger: t("filter.sizePresetLarger"),
    },
    dateFieldLabels: {
      created_at: t("filter.dateAdded"),
      modified_at: t("filter.dateModified"),
    },
    datePresetLabels: {
      today: t("filter.dateToday"),
      last_7_days: t("filter.dateLast7Days"),
      last_30_days: t("filter.dateLast30Days"),
      last_90_days: t("filter.dateLast90Days"),
      this_year: t("filter.dateThisYear"),
      earlier: t("filter.dateEarlier"),
    },
  });
  const controlsDisabled = Boolean(disabled || interactionsLocked);
  const tagSets = resolveTagFilterSets({
    tagFilter,
    excludeTagFilter,
    excludedTagFilter,
  });
  const includedTagNames = tagSets.includes;
  const excludedTagNames = tagSets.excludes;
  const selectedRatings = new Set(
    ratingFilter
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );

  // REQ-FILTER-025: default click covers the dimension's selection with just
  // the clicked value; Shift+click OR-accumulates it. See
  // dimension-filter-selection.ts for the shared resolver.
  const toggleRating = (star: number, shiftKey: boolean) => {
    const key = String(star);
    const next = applyDimensionSelectionClick([...selectedRatings], key, shiftKey);
    setRatingFilter(next.sort().join(", "));
  };

  const selectedColors = new Set(parseColorFilterValues(colorFilter));
  const tagActive = tagFilterMode === "expression"
    ? Boolean(tagFilterExpression.trim())
    : includedTagNames.length > 0 || excludedTagNames.length > 0;
  const colorActive = selectedColors.size > 0;
  const shapeActive =
    aspectRatioRanges.length > 0 ||
    aspectRatioRange.min !== "" ||
    aspectRatioRange.max !== "";
  const shapeSelectedRanges: RangeStrings[] =
    aspectRatioRanges.length > 0
      ? [...aspectRatioRanges]
      : aspectRatioRange.min || aspectRatioRange.max
        ? [{ min: aspectRatioRange.min, max: aspectRatioRange.max }]
        : [];
  const sizeActive = longEdgeRange.min !== "" || longEdgeRange.max !== "";
  const timeActive = dateFilter != null;
  const applyShapePreset = (range: RangeStrings, shiftKey: boolean) => {
    const next = togglePresetRanges(shapeSelectedRanges, range, shiftKey);
    setAspectRatioRanges(next);
    if (next.length === 1) {
      setAspectRatioRange((current) => ({
        ...current,
        min: next[0]!.min,
        max: next[0]!.max,
      }));
    } else {
      setAspectRatioRange((current) => ({
        ...current,
        min: "",
        max: "",
      }));
    }
  };
  const ratingActive = selectedRatings.size > 0;
  const favoriteActive = favoriteFilter === "yes";
  const formatActive = formatFilter.trim() !== "";
  const otherFormatTokens = [...OTHER_FORMAT_EXTENSIONS, FORMAT_TEXT_TOKEN];
  const otherGroupState = formatGroupSelectionState(
    formatFilter,
    otherFormatTokens,
  );
  const pluginFormatTokens = [
    ...new Set(pluginFormatFilters.flatMap((option) => option.extensions)),
  ];
  const pluginGroupState = formatGroupSelectionState(
    formatFilter,
    pluginFormatTokens,
  );
  const moreActive =
    favoriteFilter !== "any" ||
    sourceUrlFilter !== "any" ||
    availabilityFilter !== "any" ||
    widthRange.min !== "" ||
    widthRange.max !== "" ||
    heightRange.min !== "" ||
    heightRange.max !== "" ||
    durationRange.min !== "" ||
    durationRange.max !== "";

  // REQ-FILTER-021: click toggles a dimension's filter on/off, remembering
  // the cleared value so a second click restores it (hover, wired via the
  // pointer/focus effect above, opens the settings popover instead).
  const handleColorDimensionClick = () => {
    colorToggleRef.current.toggle(
      colorActive,
      { colorFilter, exclude: excludeColorFilter },
      { colorFilter: "", exclude: false },
      (value) => {
        setColorFilter(value.colorFilter);
        setExcludeColorFilter(value.exclude);
      },
    );
  };

  // REQ-FILTER-020: record newly-added tag names into the recency store
  // before forwarding to the caller's onTagNamesChange. Only additions are
  // recorded — removing a tag from the selection should not affect its
  // recency (it may still be worth surfacing again next time).
  const handleTagSelectionChange = (next: { includes: string[]; excludes: string[] }) => {
    const previous = new Set(
      [...includedTagNames, ...excludedTagNames].map((name) => name.toLocaleLowerCase()),
    );
    const added = [...next.includes, ...next.excludes].filter(
      (name) => !previous.has(name.toLocaleLowerCase()),
    );
    if (added.length > 0) {
      setTagRecency((current) => {
        const recency = added.reduce(
          (acc, name) => withTagFilterUsed(acc, name),
          current,
        );
        saveTagFilterRecency(recency);
        return recency;
      });
    }
    setExcludeTagFilter(false);
    onTagNamesChange(next.includes);
    setExcludedTagFilter(next.excludes.join(", "));
  };

  const handleTagsDimensionClick = () => {
    tagsToggleRef.current.toggle(
      tagActive,
      { includes: includedTagNames, excludes: excludedTagNames, expression: tagFilterExpression },
      { includes: [], excludes: [], expression: "" },
      (value) => {
        if (tagFilterMode === "expression") {
          setTagFilterExpression?.(value.expression);
        } else {
          setExcludeTagFilter(false);
          onTagNamesChange(value.includes);
          setExcludedTagFilter(value.excludes.join(", "));
        }
      },
    );
  };

  const handleShapeDimensionClick = () => {
    shapeToggleRef.current.toggle(
      shapeActive,
      { range: aspectRatioRange, presets: [...aspectRatioRanges] },
      { range: EMPTY_RANGE, presets: [] },
      (value) => {
        setAspectRatioRange(value.range);
        setAspectRatioRanges(value.presets);
      },
    );
  };

  const handleRatingDimensionClick = () => {
    ratingToggleRef.current.toggle(
      ratingActive,
      { ratingFilter, exclude: excludeRatingFilter },
      { ratingFilter: "", exclude: false },
      (value) => {
        setRatingFilter(value.ratingFilter);
        setExcludeRatingFilter(value.exclude);
      },
    );
  };

  const handleSizeDimensionClick = () => {
    sizeToggleRef.current.toggle(
      sizeActive,
      longEdgeRange,
      EMPTY_RANGE,
      setLongEdgeRange,
    );
  };

  const handleTimeDimensionClick = () => {
    if (!setDateFilter) return;
    timeToggleRef.current.toggle(
      timeActive,
      dateFilter ?? null,
      null,
      setDateFilter,
    );
  };

  const handleFormatDimensionClick = () => {
    formatToggleRef.current.toggle(
      formatActive,
      { formatFilter, exclude: excludeFormatFilter },
      { formatFilter: "", exclude: false },
      (value) => {
        setFormatFilter(value.formatFilter);
        setExcludeFormatFilter(value.exclude);
      },
    );
  };

  const handleMoreDimensionClick = () => {
    moreToggleRef.current.toggle(
      moreActive,
      {
        favoriteFilter,
        sourceUrlFilter,
        availabilityFilter,
        excludeAvailabilityFilter,
        widthRange,
        heightRange,
        durationRange,
      },
      {
        favoriteFilter: "any",
        sourceUrlFilter: "any",
        availabilityFilter: "any",
        excludeAvailabilityFilter: false,
        widthRange: EMPTY_RANGE,
        heightRange: EMPTY_RANGE,
        durationRange: EMPTY_RANGE,
      },
      (value) => {
        setFavoriteFilter(value.favoriteFilter);
        setSourceUrlFilter(value.sourceUrlFilter);
        setAvailabilityFilter(value.availabilityFilter);
        setExcludeAvailabilityFilter(value.excludeAvailabilityFilter);
        setWidthRange(value.widthRange);
        setHeightRange(value.heightRange);
        setDurationRange(value.durationRange);
      },
    );
  };

  return (
    <div className="dimension-filter-bar" ref={rootRef}>
      <div className="dimension-filter-dims" role="toolbar" aria-label={t("filter.dimensions")}>
        <div className="dimension-filter-dim" data-dimension="color" ref={colorDimRef}>
          <DimensionButton
            active={colorActive}
            disabled={controlsDisabled}
            excluding={excludeColorFilter && colorActive}
            icon="palette"
            label={t("filter.dimColor")}
            onClick={handleColorDimensionClick}
            open={openDimension === "color"}
          />
          {openDimension === "color" && (
            <PortaledPopover
              anchorRef={colorDimRef}
              className="dimension-filter-popover is-color-filter"
              data-dimension="color"
              role="dialog"
            >
              <ColorFilterPopover
                colorFilter={colorFilter}
                colorFilterPrefs={colorFilterPrefs}
                colorSimilarity={colorSimilarity}
                disabled={controlsDisabled}
                excludeColorFilter={excludeColorFilter}
                onColorFilterPrefsChange={onColorFilterPrefsChange}
                setColorFilter={setColorFilter}
                setColorSimilarity={setColorSimilarity}
                setExcludeColorFilter={setExcludeColorFilter}
              />
            </PortaledPopover>
          )}
        </div>

        <div className="dimension-filter-dim" data-dimension="tags" ref={tagsDimRef}>
          <DimensionButton
            active={tagActive}
            disabled={controlsDisabled}
            excluding={excludedTagNames.length > 0 && includedTagNames.length === 0}
            icon="tag"
            label={t("filter.dimTags")}
            onClick={handleTagsDimensionClick}
            open={openDimension === "tags"}
          />
          {openDimension === "tags" && (
            <PortaledPopover
              anchorRef={tagsDimRef}
              className="dimension-filter-popover is-tag-filter"
              data-dimension="tags"
              role="dialog"
            >
              <FilterTagPicker
                disabled={controlsDisabled}
                excludedNames={excludedTagNames}
                includedNames={includedTagNames}
                expression={tagFilterExpression}
                lastValidExpression={tagFilterLastValidExpression}
                onExpressionChange={setTagFilterExpression ?? (() => {})}
                expressionMode={tagFilterMode === "expression"}
                onExpressionModeChange={(value) => setTagFilterMode?.(value ? "expression" : "selection")}
                tagMatch={tagFilterMatch}
                onTagMatchChange={(value) => setTagFilterMatch?.(value)}
                onChange={handleTagSelectionChange}
                recentNames={tagRecency.names}
                tags={tags}
              />
              <div className="dimension-filter-check-row">
                <label className="dimension-filter-check">
                  <input
                    checked={includeAiTag}
                    disabled={controlsDisabled}
                    onChange={(event) => setIncludeAiTag(event.target.checked)}
                    type="checkbox"
                  />
                  <span className="inspector-ai-badge">{t("filter.ai")}</span>
                </label>
              </div>
              <p className="dimension-filter-hint">{t("filter.tagClickHint")}</p>
            </PortaledPopover>
          )}
        </div>

        <div className="dimension-filter-dim" data-dimension="shape" ref={shapeDimRef}>
          <DimensionButton
            active={shapeActive}
            disabled={controlsDisabled}
            icon="shapes"
            label={t("filter.dimShape")}
            onClick={handleShapeDimensionClick}
            open={openDimension === "shape"}
          />
          {openDimension === "shape" && (
            <PortaledPopover
              anchorRef={shapeDimRef}
              className="dimension-filter-popover"
              data-dimension="shape"
              role="dialog"
            >
              <FilterPresetChips
                disabled={controlsDisabled}
                label={t("filter.orientation")}
                onToggle={applyShapePreset}
                presets={ORIENTATION_PRESETS.map((preset) => ({
                  label:
                    preset.id === "landscape"
                      ? t("filter.landscape")
                      : t("filter.portrait"),
                  range: preset.range,
                }))}
                selected={shapeSelectedRanges}
              />
              <FilterPresetChips
                disabled={controlsDisabled}
                label={t("filter.aspectRatioPresets")}
                onToggle={applyShapePreset}
                presets={ASPECT_RATIO_PRESETS.map((preset) => ({
                  label: preset.label,
                  range: aspectRatioPresetRange(preset),
                }))}
                selected={shapeSelectedRanges}
              />
              <TechnicalRangeFilter
                label={t("filter.aspectRatio")}
                range={aspectRatioRange}
                setRange={(next) => {
                  setAspectRatioRange(next);
                  const resolved =
                    typeof next === "function" ? next(aspectRatioRange) : next;
                  setAspectRatioRanges(
                    resolved.min || resolved.max
                      ? [{ min: resolved.min, max: resolved.max }]
                      : [],
                  );
                }}
                step="0.01"
              />
              <p className="dimension-filter-hint">{t("filter.shiftMultiSelectHint")}</p>
            </PortaledPopover>
          )}
        </div>

        <div className="dimension-filter-dim" data-dimension="size" ref={sizeDimRef}>
          <DimensionButton
            active={sizeActive}
            disabled={controlsDisabled}
            excluding={longEdgeRange.exclude && sizeActive}
            icon="fit-window"
            label={t("filter.dimSize")}
            onClick={handleSizeDimensionClick}
            open={openDimension === "size"}
          />
          {openDimension === "size" && (
            <PortaledPopover
              anchorRef={sizeDimRef}
              className="dimension-filter-popover"
              data-dimension="size"
              role="dialog"
            >
              <FilterPresetChips
                disabled={controlsDisabled}
                label={t("filter.sizePresets")}
                onToggle={(range) =>
                  setLongEdgeRange((current) => ({
                    ...current,
                    ...togglePresetRange(current, range),
                  }))
                }
                presets={BROWSE_SIZE_PRESETS.map((preset) => ({
                  label: t(
                    preset.id === "smaller"
                      ? "filter.sizePresetSmaller"
                      : preset.id === "1k"
                        ? "filter.sizePreset1k"
                        : preset.id === "2k"
                          ? "filter.sizePreset2k"
                          : preset.id === "4k"
                            ? "filter.sizePreset4k"
                            : "filter.sizePresetLarger",
                  ),
                  range: preset.range,
                }))}
                selected={sizeActive ? [{ min: longEdgeRange.min, max: longEdgeRange.max }] : []}
              />
              <TechnicalRangeFilter
                label={t("filter.longEdgePx")}
                range={longEdgeRange}
                setRange={setLongEdgeRange}
              />
            </PortaledPopover>
          )}
        </div>

        {setDateFilter ? (
          <div className="dimension-filter-dim" data-dimension="time" ref={timeDimRef}>
            <DimensionButton
              active={timeActive}
              disabled={controlsDisabled}
              icon="clock"
              label={t("filter.dimTime")}
              onClick={handleTimeDimensionClick}
              open={openDimension === "time"}
            />
            {openDimension === "time" && (
              <PortaledPopover
                anchorRef={timeDimRef}
                className="dimension-filter-popover"
                data-dimension="time"
                role="dialog"
              >
                <AssetDateFilterPopover
                  disabled={controlsDisabled}
                  onChange={setDateFilter}
                  value={dateFilter ?? null}
                />
              </PortaledPopover>
            )}
          </div>
        ) : null}

        <div className="dimension-filter-dim" data-dimension="rating" ref={ratingDimRef}>
          <DimensionButton
            active={ratingActive}
            disabled={controlsDisabled}
            excluding={excludeRatingFilter && ratingActive}
            icon="star"
            label={t("filter.dimRating")}
            onClick={handleRatingDimensionClick}
            open={openDimension === "rating"}
          />
          {openDimension === "rating" && (
            <PortaledPopover
              anchorRef={ratingDimRef}
              className="dimension-filter-popover"
              data-dimension="rating"
              role="dialog"
            >
              <div className="dimension-rating-row" role="group">
                {[5, 4, 3, 2, 1, 0].map((star) => (
                  <button
                    aria-pressed={selectedRatings.has(String(star))}
                    className={`dimension-rating-chip${selectedRatings.has(String(star)) ? " is-active" : ""}`}
                    disabled={controlsDisabled}
                    key={star}
                    onClick={(event) => toggleRating(star, event.shiftKey)}
                    type="button"
                  >
                    {star === 0 ? t("filter.unrated") : `${star}★`}
                  </button>
                ))}
              </div>
              <div className="dimension-filter-check-row">
                <label className="dimension-filter-check">
                  <input
                    checked={excludeRatingFilter}
                    disabled={disabled || selectedRatings.size === 0}
                    onChange={(event) =>
                      setExcludeRatingFilter(event.target.checked)
                    }
                    type="checkbox"
                  />
                  {t("filter.exclude")}
                </label>
                <label className="dimension-filter-check">
                  <input
                    checked={includeAiRating}
                    disabled={controlsDisabled}
                    onChange={(event) => setIncludeAiRating(event.target.checked)}
                    type="checkbox"
                  />
                  <span className="inspector-ai-badge">{t("filter.ai")}</span>
                </label>
              </div>
              <p className="dimension-filter-hint">{t("filter.shiftMultiSelectHint")}</p>
            </PortaledPopover>
          )}
        </div>

        <div className="dimension-filter-dim">
          <DimensionButton
            active={favoriteActive}
            disabled={controlsDisabled}
            icon="heart"
            label={t("filter.favoriteOnly")}
            onClick={() => setFavoriteFilter(favoriteActive ? "any" : "yes")}
          />
        </div>

        <div className="dimension-filter-dim" data-dimension="format" ref={formatDimRef}>
          <DimensionButton
            active={formatActive}
            disabled={controlsDisabled}
            excluding={excludeFormatFilter && formatActive}
            icon="file"
            label={t("filter.dimFormat")}
            onClick={handleFormatDimensionClick}
            open={openDimension === "format"}
          />
          {openDimension === "format" && (
            <PortaledPopover
              anchorRef={formatDimRef}
              className="dimension-filter-popover is-wide format-filter-popover"
              data-dimension="format"
              role="dialog"
            >
              <input
                aria-label={t("filter.format")}
                className="text-field"
                disabled={controlsDisabled}
                onChange={(event) => setFormatFilter(event.target.value)}
                placeholder="png, jpg, mp4"
                value={formatFilter}
              />
              {FORMAT_FILTER_GROUPS.map((group) => {
                const groupState = formatGroupSelectionState(
                  formatFilter,
                  group.extensions,
                );
                return (
                  <div className="format-filter-group" key={group.labelKey}>
                    <FormatGroupCheckbox
                      checked={groupState === "all"}
                      disabled={controlsDisabled}
                      indeterminate={groupState === "partial"}
                      label={t(group.labelKey)}
                      onToggle={() =>
                        setFormatFilter(
                          toggleFormatGroup(formatFilter, group.extensions),
                        )
                      }
                    />
                    <div className="filter-presets" role="group">
                      {group.extensions.map((ext) => {
                        const active = formatTokensHas(formatFilter, ext);
                        return (
                          <button
                            aria-pressed={active}
                            className={`filter-preset-chip${active ? " is-active" : ""}`}
                            disabled={controlsDisabled}
                            key={ext}
                            onClick={(event) =>
                              setFormatFilter(
                                toggleFormatToken(
                                  formatFilter,
                                  ext,
                                  event.shiftKey,
                                ),
                              )
                            }
                            type="button"
                          >
                            {ext === "serpentweb"
                              ? t("filter.formatOnlineWebpage")
                              : ext === "serpentvideo"
                                ? t("filter.formatOnlineVideo")
                                : ext === FORMAT_SPRITE_TOKEN
                                  ? t("filter.formatSprite")
                                  : ext === FORMAT_LIVE_PHOTO_TOKEN
                                    ? t("filter.formatLivePhoto")
                                    : ext}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {pluginFormatFilters.length > 0 && (
                <div className="format-filter-group">
                  <FormatGroupCheckbox
                    checked={pluginGroupState === "all"}
                    disabled={controlsDisabled}
                    indeterminate={pluginGroupState === "partial"}
                    label={t("filter.formatGroupPlugin")}
                    onToggle={() =>
                      setFormatFilter(
                        toggleFormatGroup(formatFilter, pluginFormatTokens),
                      )
                    }
                  />
                  <div className="filter-presets" role="group">
                    {pluginFormatFilters.map((option) => {
                      const active =
                        formatGroupSelectionState(
                          formatFilter,
                          option.extensions,
                        ) === "all";
                      return (
                        <button
                          aria-pressed={active}
                          className={`filter-preset-chip${active ? " is-active" : ""}`}
                          disabled={controlsDisabled}
                          key={option.id}
                          onClick={(event) => {
                            if (option.extensions.length === 1) {
                              setFormatFilter(
                                toggleFormatToken(
                                  formatFilter,
                                  option.extensions[0]!,
                                  event.shiftKey,
                                ),
                              );
                              return;
                            }
                            if (event.shiftKey) {
                              setFormatFilter(
                                toggleFormatGroup(formatFilter, option.extensions),
                              );
                              return;
                            }
                            const nextOnly = option.extensions.join(", ");
                            setFormatFilter(
                              formatFilter.trim().toLowerCase() === nextOnly
                                ? ""
                                : nextOnly,
                            );
                          }}
                          type="button"
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="format-filter-group">
                <FormatGroupCheckbox
                  checked={otherGroupState === "all"}
                  disabled={controlsDisabled}
                  indeterminate={otherGroupState === "partial"}
                  label={t("filter.formatGroupMisc")}
                  onToggle={() =>
                    setFormatFilter(
                      toggleFormatGroup(formatFilter, otherFormatTokens),
                    )
                  }
                />
                <div className="filter-presets" role="group">
                  {otherFormatTokens.map((ext) => {
                    const active = formatTokensHas(formatFilter, ext);
                    return (
                      <button
                        aria-pressed={active}
                        className={`filter-preset-chip${active ? " is-active" : ""}`}
                        disabled={controlsDisabled}
                        key={ext}
                        onClick={(event) =>
                          setFormatFilter(
                            toggleFormatToken(
                              formatFilter,
                              ext,
                              event.shiftKey,
                            ),
                          )
                        }
                        type="button"
                      >
                        {ext === FORMAT_TEXT_TOKEN
                          ? t("filter.formatText")
                          : ext}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="format-filter-group">
                <FormatGroupCheckbox
                  checked={formatTokensHas(formatFilter, FORMAT_UNKNOWN_TOKEN)}
                  disabled={controlsDisabled}
                  indeterminate={false}
                  label={t("filter.formatUnrecognized")}
                  onToggle={() =>
                    setFormatFilter(
                      toggleFormatGroup(formatFilter, [FORMAT_UNKNOWN_TOKEN]),
                    )
                  }
                />
              </div>
              <label className="dimension-filter-check">
                <input
                  checked={excludeFormatFilter}
                  disabled={disabled || !formatFilter.trim()}
                  onChange={(event) =>
                    setExcludeFormatFilter(event.target.checked)
                  }
                  type="checkbox"
                />
                {t("filter.exclude")}
              </label>
              <p className="dimension-filter-hint">{t("filter.shiftMultiSelectHint")}</p>
            </PortaledPopover>
          )}
        </div>

        <div className="dimension-filter-dim" data-dimension="more" ref={moreDimRef}>
          <DimensionButton
            disabled={controlsDisabled}
            icon="menu"
            label={t("filter.dimMore")}
            onClick={handleMoreDimensionClick}
            open={openDimension === "more"}
          />
          {openDimension === "more" && (
            <PortaledPopover
              anchorRef={moreDimRef}
              className="dimension-filter-popover is-wide"
              data-dimension="more"
              role="dialog"
            >
              <label>
                {t("filter.favoriteField")}
                <Select
                  aria-label={t("filter.favorite")}
                  className="text-field"
                  disabled={controlsDisabled}
                  onValueChange={(value) =>
                    setFavoriteFilter(value as typeof favoriteFilter)
                  }
                  options={[
                    { value: "any", label: t("common.none") },
                    { value: "yes", label: t("filter.favoriteOnly") },
                    { value: "no", label: t("filter.notFavorite") },
                  ]}
                  value={favoriteFilter}
                />
              </label>
              <label>
                {t("filter.sourceUrlField")}
                <Select
                  aria-label={t("filter.sourceUrl")}
                  className="text-field"
                  disabled={controlsDisabled}
                  onValueChange={(value) =>
                    setSourceUrlFilter(value as typeof sourceUrlFilter)
                  }
                  options={[
                    { value: "any", label: t("common.none") },
                    { value: "yes", label: t("filter.hasSourceUrl") },
                    { value: "no", label: t("filter.noSourceUrl") },
                  ]}
                  value={sourceUrlFilter}
                />
              </label>
              <label>
                {t("filter.availabilityField")}
                <Select
                  aria-label={t("filter.availability")}
                  className="text-field"
                  disabled={controlsDisabled}
                  onValueChange={(value) =>
                    setAvailabilityFilter(value as typeof availabilityFilter)
                  }
                  options={[
                    { value: "any", label: t("common.all") },
                    { value: "available", label: t("filter.available") },
                    { value: "missing", label: t("filter.missing") },
                  ]}
                  value={availabilityFilter}
                />
              </label>
              <label className="dimension-filter-check">
                <input
                  checked={excludeAvailabilityFilter}
                  disabled={disabled || availabilityFilter === "any"}
                  onChange={(event) =>
                    setExcludeAvailabilityFilter(event.target.checked)
                  }
                  type="checkbox"
                />
                {t("filter.exclude")}
              </label>
              <TechnicalRangeFilter
                label={t("filter.widthPx")}
                range={widthRange}
                setRange={setWidthRange}
              />
              <TechnicalRangeFilter
                label={t("filter.heightPx")}
                range={heightRange}
                setRange={setHeightRange}
              />
              <TechnicalRangeFilter
                label={t("filter.durationSec")}
                range={durationRange}
                setRange={setDurationRange}
                step="0.1"
              />
            </PortaledPopover>
          )}
        </div>

        {onSelectFirst && (
          <div className="dimension-filter-dim" ref={firstRef}>
            <DimensionButton
              icon="check"
              label={t("filter.selectFirst")}
              disabled={controlsDisabled}
              open={openDimension === "first"}
              onClick={() => setOpenDimension(current => current === "first" ? null : "first")}
            />
            {openDimension === "first" && (
              <PortaledPopover anchorRef={firstRef} className="dimension-filter-popover" role="dialog">
                <form data-select-first="" onSubmit={event => {
                  event.preventDefault();
                  const count = Number(new FormData(event.currentTarget).get("count"));
                  if (!Number.isSafeInteger(count) || count < 1) return;
                  setOpenDimension(null);
                  onSelectFirst(count);
                }}>
                  <label>
                    {t("filter.firstCount")}
                    <input autoFocus required className="text-field" type="number" min={1} step={1} name="count" />
                  </label>
                  <button className="primary-button" type="submit">{t("common.confirm")}</button>
                </form>
              </PortaledPopover>
            )}
          </div>
        )}
        <SortModeControl
          allowRelevance={allowRelevance}
          disabled={controlsDisabled}
          onShuffle={onShuffle}
          setSortField={setSortField}
          setSortOrder={setSortOrder}
          shuffleActive={shuffleActive}
          sortField={sortField}
          sortOrder={sortOrder}
        />
      </div>

      {chips.length > 0 && (
        <div className="dimension-filter-chips" aria-label={t("filter.activeFilters")}>
          {chips.map((chip) => {
            const label = labelForActiveChip(chip.id, t);
            return (
              <button
                className="dimension-active-chip"
                key={chip.id}
                onClick={() => onClearFilter(chip.id)}
                type="button"
                data-hover-tip={t("filter.clearChip")}
              >
                <span>
                  {label}
                  {chip.detail ? ` · ${chip.detail}` : ""}
                </span>
                <Icon name="close" size={10} />
              </button>
            );
          })}
          <button
            className="dimension-active-chip is-clear-all"
            onClick={() => onClearFilter("all")}
            type="button"
          >
            {t("filter.clearAll")}
          </button>
        </div>
      )}
    </div>
  );
}

function labelForActiveChip(id: string, t: ReturnType<typeof useT>): string {
  switch (id) {
    case "color":
      return t("filter.dimColor");
    case "format":
      return t("filter.formatField");
    case "tag":
      return t("filter.tagField");
    case "rating":
      return t("filter.ratingField");
    case "favorite":
      return t("filter.favoriteField");
    case "source_url":
      return t("filter.sourceUrlField");
    case "availability":
      return t("filter.availabilityField");
    case "aspect_ratio":
      return t("filter.aspectRatio");
    case "long_edge":
      return t("filter.dimSize");
    case "asset_date":
      return t("filter.dimTime");
    case "width":
      return t("filter.widthPx");
    case "height":
      return t("filter.heightPx");
    case "duration":
      return t("filter.durationSec");
    default:
      return id;
  }
}
