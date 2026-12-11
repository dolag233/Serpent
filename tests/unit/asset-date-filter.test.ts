import { describe, expect, it } from "vitest";

import {
  assetDateFilterDetail,
  createAssetDateFilterValue,
  resolveAssetDateFilterRange,
} from "../../src/renderer/asset-date-filter";

describe("asset date filter ranges (U-09)", () => {
  const now = new Date("2026-12-09T12:30:00.000Z");

  it("resolves rolling periods and the older-than-90-days condition", () => {
    expect(resolveAssetDateFilterRange("last_7_days", now)).toEqual({
      min: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      maxExclusive: now.toISOString(),
    });
    expect(resolveAssetDateFilterRange("earlier", now)).toEqual({
      min: null,
      maxExclusive: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString(),
    });
  });

  it("uses local calendar boundaries for today and this year", () => {
    const today = resolveAssetDateFilterRange("today", now)!;
    const start = new Date(today.min!);
    const end = new Date(today.maxExclusive!);
    expect(start.getHours()).toBe(0);
    expect(start.getDate()).toBe(now.getDate());
    expect(end.getDate()).toBe(now.getDate() + 1);

    const year = resolveAssetDateFilterRange("this_year", now)!;
    expect(new Date(year.min!).getFullYear()).toBe(now.getFullYear());
    expect(new Date(year.min!).getMonth()).toBe(0);
  });

  it("accepts inclusive custom calendar dates as a half-open timestamp range", () => {
    const value = createAssetDateFilterValue({
      dateField: "modified_at",
      preset: "custom",
      customStart: "2026-12-01",
      customEnd: "2026-12-09",
      now,
    });
    expect(value).toMatchObject({
      dateField: "modified_at",
      preset: "custom",
      customStart: "2026-12-01",
      customEnd: "2026-12-09",
    });
    expect(value?.maxExclusive).toBeTruthy();
    expect(assetDateFilterDetail(value!)).toBe("2026-12-01–2026-12-09");
  });

  it("rejects reversed and invalid custom ranges", () => {
    expect(resolveAssetDateFilterRange("custom", now, "2026-12-10", "2026-12-09")).toBeNull();
    expect(resolveAssetDateFilterRange("custom", now, "2026-02-30", "")).toBeNull();
    expect(resolveAssetDateFilterRange("custom", now, "", "")).toBeNull();
  });
});
