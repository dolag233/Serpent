// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BrowseEmptyActions } from "../../src/renderer/BrowseEmptyActions";
import { LocaleProvider } from "../../src/renderer/i18n";

describe("BrowseEmptyActions (U-12)", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    container = null;
    root = null;
  });

  it("shows only import files and import folder actions", () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "en" },
          createElement(BrowseEmptyActions, {
            disabled: false,
            onImportFiles: vi.fn(),
            onImportFolder: vi.fn(),
          }),
        ),
      );
    });

    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Import files",
      "Import folder",
    ]);
  });
});
