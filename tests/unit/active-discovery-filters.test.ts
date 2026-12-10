import { describe, expect, it } from "vitest";

import {
  buildActiveFilterChips,
  type DiscoveryFilterSnapshot,
} from "../../src/renderer/active-discovery-filters";

const empty: DiscoveryFilterSnapshot = {
  colorFilter: "",
  excludeColorFilter: false,
  formatFilter: "",
  excludeFormatFilter: false,
  tagFilter: "",
  excludeTagFilter: false,
  includeAiTagFilter: true,
  ratingFilter: "",
  excludeRatingFilter: false,
  includeAiRatingFilter: true,
  favoriteFilter: "any",
  sourceUrlFilter: "any",
  availabilityFilter: "any",
  excludeAvailabilityFilter: false,
  widthRange: { min: "", max: "", exclude: false },
  heightRange: { min: "", max: "", exclude: false },
  aspectRatioRange: { min: "", max: "", exclude: false },
  longEdgeRange: { min: "", max: "", exclude: false },
  durationRange: { min: "", max: "", exclude: false },
};

describe("buildActiveFilterChips", () => {
  it("does not expose stale selection chips after an expression is cleared", () => {
    const chips = buildActiveFilterChips({
      ...empty, tagFilterMode: "expression", tagFilter: "old-tag", tagFilterExpression: "",
      excludedTagFilter: "old-exclusion",
    });
    expect(chips).toEqual([]);
  });
  it("returns no chips when discovery filters are idle", () => {
    expect(buildActiveFilterChips(empty)).toEqual([]);
  });

  it("lists tag, format, rating, and aspect chips with details", () => {
    const chips = buildActiveFilterChips({
      ...empty,
      formatFilter: "png, jpg",
      excludeFormatFilter: true,
      tagFilter: "hero",
      ratingFilter: "4, 5",
      aspectRatioRange: { min: "1.52", max: "1.68", exclude: false },
      favoriteFilter: "yes",
    });
    expect(chips.map((chip) => chip.id)).toEqual([
      "format",
      "tag",
      "rating",
      "favorite",
      "aspect_ratio",
    ]);
    expect(chips[0]?.detail).toBe("−png, jpg");
    expect(chips[4]?.detail).toBe("1.52–1.68");
  });

  it("localizes the unified text format token in chip detail", () => {
    const chips = buildActiveFilterChips(
      { ...empty, formatFilter: "text" },
      { textFormatLabel: "文本" },
    );
    expect(chips).toEqual([
      {
        id: "format",
        labelKey: "filter.formatField",
        detail: "文本",
      },
    ]);
  });

  it("localizes the unrecognized format token in chip detail", () => {
    const chips = buildActiveFilterChips(
      { ...empty, formatFilter: "unknown" },
      { unknownFormatLabel: "其他" },
    );
    expect(chips).toEqual([
      {
        id: "format",
        labelKey: "filter.formatField",
        detail: "其他",
      },
    ]);
  });

  it("maps plugin-contributed format tokens using customFormatLabels", () => {
    const chips = buildActiveFilterChips(
      { ...empty, formatFilter: "serpboard" },
      { customFormatLabels: { serpboard: "画板" } },
    );
    expect(chips).toEqual([
      {
        id: "format",
        labelKey: "filter.formatField",
        detail: "画板",
      },
    ]);
  });

  it("labels size presets as a separate size condition and keeps custom ranges readable", () => {
    const preset = buildActiveFilterChips(
      { ...empty, longEdgeRange: { min: "3200", max: "", exclude: false } },
      { sizePresetLabels: { "4k": "4K" } },
    );
    expect(preset).toEqual([
      { id: "long_edge", labelKey: "filter.dimSize", detail: "4K" },
    ]);

    const custom = buildActiveFilterChips({
      ...empty,
      longEdgeRange: { min: "1000", max: "2000", exclude: false },
    });
    expect(custom[0]).toEqual({
      id: "long_edge",
      labelKey: "filter.dimSize",
      detail: "1000–2000",
    });
  });

  it("shows added or modified date and the selected relative period", () => {
    const chips = buildActiveFilterChips(
      {
        ...empty,
        dateFilter: {
          dateField: "created_at",
          preset: "last_30_days",
          min: "2026-11-09T00:00:00.000Z",
          maxExclusive: "2026-12-09T00:00:00.000Z",
        },
      },
      {
        dateFieldLabels: { created_at: "Added" },
        datePresetLabels: { last_30_days: "Last 30 days" },
      },
    );
    expect(chips).toEqual([
      { id: "asset_date", labelKey: "filter.dimTime", detail: "Added · Last 30 days" },
    ]);
  });
});
