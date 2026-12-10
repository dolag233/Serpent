// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { CanvasPrefixReadout } from "../../src/renderer/CanvasPrefixReadout";
import { LocaleProvider } from "../../src/renderer/i18n";
import { EMPTY_CANVAS_TYPEAHEAD } from "../../src/renderer/canvas-prefix-typeahead";

describe("CanvasPrefixReadout (U-11)", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    container = null;
    root = null;
  });

  it("shows the prefix and match count attached to the focused asset id", () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "en" },
          createElement(CanvasPrefixReadout, {
            state: {
              ...EMPTY_CANVAS_TYPEAHEAD,
              prefix: "chr",
              matchIndex: 1,
              matchCount: 3,
              matchedAssetId: "asset-2",
            },
          }),
        ),
      );
    });
    expect(container.querySelector("[data-canvas-prefix-readout]")?.getAttribute("data-target-asset-id")).toBe("asset-2");
    expect(container.textContent).toContain("chr");
    expect(container.textContent).toContain("2");
    expect(container.textContent).toContain("3");
  });

  it("hides the readout when there is no match", () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "en" },
          createElement(CanvasPrefixReadout, {
            state: { ...EMPTY_CANVAS_TYPEAHEAD, prefix: "missing" },
          }),
        ),
      );
    });
    expect(container.querySelector("[data-canvas-prefix-readout]")).toBeNull();
  });
});
