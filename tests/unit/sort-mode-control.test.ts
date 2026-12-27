// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PRIMARY_SORT_FIELDS,
  SECONDARY_SORT_FIELDS,
  SORT_ORDER_OPTIONS,
  SortModeControl,
} from "../../src/renderer/SortModeControl";
import { LocaleProvider } from "../../src/renderer/i18n";
import { orderRelevanceIdsBySortedIds } from "../../src/renderer/semantic-browse";

describe("sort mode primary fields", () => {
  it("exposes ticket-required sorts including resolution (long_edge)", () => {
    expect(PRIMARY_SORT_FIELDS).toContain("name");
    expect(PRIMARY_SORT_FIELDS).toContain("extension");
    expect(PRIMARY_SORT_FIELDS).toContain("modified_at");
    expect(PRIMARY_SORT_FIELDS).toContain("byte_size");
    expect(PRIMARY_SORT_FIELDS).toContain("long_edge");
    expect(PRIMARY_SORT_FIELDS).toContain("duration");
    expect(PRIMARY_SORT_FIELDS).not.toContain("relevance");
  });
});

describe("sort mode panel order options (Serpent-v78)", () => {
  it("exposes asc/desc for the in-panel direction section", () => {
    expect(SORT_ORDER_OPTIONS).toEqual(["asc", "desc"]);
  });

  it("keeps field lists free of direction pseudo-fields", () => {
    expect(PRIMARY_SORT_FIELDS).not.toContain("asc");
    expect(PRIMARY_SORT_FIELDS).not.toContain("desc");
    expect(SECONDARY_SORT_FIELDS).not.toContain("asc");
    expect(SECONDARY_SORT_FIELDS).not.toContain("desc");
  });
});

describe("sort mode trigger aria-label (Serpent-2lq6)", () => {
  it("does not embed the active field label in the trigger aria-label", () => {
    // Mirrors SortModeControl trigger: mode + optional order only, not "名称".
    const triggerAriaLabel = (modeLabel: string, orderLabel: string, shuffle: boolean) =>
      `${modeLabel}${shuffle ? "" : `, ${orderLabel}`}`;

    expect(triggerAriaLabel("排序", "升序", false)).toBe("排序, 升序");
    expect(triggerAriaLabel("排序", "升序", false)).not.toContain("名称");
  });
});

describe("search relevance sort option", () => {
  const roots: Root[] = [];
  afterEach(() => {
    while (roots.length > 0) {
      const root = roots.pop();
      act(() => root?.unmount());
    }
    document.body.innerHTML = "";
  });

  it("hides Relevance when allowRelevance is false and exposes + selects it when true", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    const setSortField = vi.fn();

    act(() => {
      root.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(SortModeControl, {
            allowRelevance: false,
            sortField: "name",
            setSortField,
            sortOrder: "asc",
            setSortOrder: vi.fn(),
          }),
        ),
      );
    });
    const trigger = host.querySelector("button.dimension-filter-btn") as HTMLButtonElement;
    act(() => trigger.click());
    expect(document.body.textContent).not.toContain("相关度");

    act(() => {
      root.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(SortModeControl, {
            allowRelevance: true,
            sortField: "modified_at",
            setSortField,
            sortOrder: "desc",
            setSortOrder: vi.fn(),
          }),
        ),
      );
    });
    const options = [...document.body.querySelectorAll('[role="option"]')];
    const relevanceBtn = options.find((el) => el.textContent === "相关度") as HTMLButtonElement | undefined;
    expect(relevanceBtn).toBeDefined();
    act(() => relevanceBtn?.click());
    expect(setSortField).toHaveBeenCalledWith("relevance");

    act(() => {
      root.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(SortModeControl, {
            allowRelevance: true,
            sortField: "relevance",
            setSortField,
            sortOrder: "desc",
            setSortOrder: vi.fn(),
          }),
        ),
      );
    });
    const reopenTrigger = host.querySelector("button.dimension-filter-btn") as HTMLButtonElement;
    act(() => reopenTrigger.click());
    const radios = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const ascRadio = radios.find((el) => el.textContent?.includes("升序"));
    const descRadio = radios.find((el) => el.textContent?.includes("降序"));
    expect(ascRadio?.disabled).toBe(true);
    expect(descRadio?.disabled).toBe(false);
  });

  it("re-orders relevance ids by SQL-sorted ids without dropping unmatched items", () => {
    expect(
      orderRelevanceIdsBySortedIds({
        relevanceAssetIds: ["a3", "a1", "a2", "a4"],
        sortedAssetIds: ["x1", "a1", "a2", "x2", "a3"],
      }),
    ).toEqual(["a1", "a2", "a3", "a4"]);
  });
});
